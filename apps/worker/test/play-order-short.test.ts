import { env, exports } from "cloudflare:workers";
import { gameEventSchema, publicTeamId } from "@hell-ict/domain";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { recordGameProgress } from "../src/progress.js";
import { progressStopsSchema } from "../src/progress-stops.js";
import { advance, applied, CLEAR, command, POLITE_REPLY, send } from "./game-command-support.js";
import { clock } from "./game-support.js";
import { get, postJson, TEST_ORIGIN } from "./support.js";

/*
 * The Worker under another scenario's play order: content's `scenarioSteps` is replaced with
 * `vi.mock` (as another scenario replaces the file), so the domain, the Durable Objects and the
 * routes all load with it. The code has no branch for tests.
 */

/** A scenario without Stage 1 and the stages after Stage 3. */
const steps = vi.hoisted(() => ["prologue", "s2", "s3", "final"] as const);

vi.mock("@hell-ict/content", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scenarioSteps: steps,
}));

beforeEach(() => {
  clock.reset();
});

type Stage = (typeof steps)[number];

/** Plays the short order on the regular route up to entering `target`. */
const playTo = async (teamCode: string, target: Stage): Promise<void> => {
  for (const [index, stage] of steps.entries()) {
    if (stage === target) return;
    await CLEAR[stage]?.(teamCode);
    clock.advanceBy(5_000);
    await applied(teamCode, advance(stage, steps[index + 1] ?? "final"));
    clock.advanceBy(1_000);
  }
};

const progressRowSchema = z.object({ pos: z.number(), view: z.string(), kind: z.string() });

const progressRows = async (teamCode: string) => {
  const rows = await env.PROGRESS_DB.prepare(
    "SELECT pos, view, kind FROM progress_events WHERE team_code = ? ORDER BY id",
  )
    .bind(teamCode)
    .all();
  return z.array(progressRowSchema).parse(rows.results);
};

const summaryTeamsSchema = z.object({
  teams: z.array(z.object({ publicId: z.string(), pos: z.number() }).loose()),
});

const ADMIN_TOKEN = "test-admin-token-0123456789abcdef";

const gmGet = async (path: string, token: string | null): Promise<Response> => {
  const saved = { ADMIN_TOKEN: env.ADMIN_TOKEN, EVENT_NO: env.EVENT_NO };
  Object.assign(env, { ADMIN_TOKEN, EVENT_NO: "71" });
  try {
    return await exports.default.fetch(
      new Request(`${TEST_ORIGIN}${path}`, {
        headers:
          token === null
            ? { "Sec-Fetch-Site": "same-origin" }
            : { "Sec-Fetch-Site": "same-origin", Authorization: `Bearer ${token}` },
      }),
    );
  } finally {
    Object.assign(env, saved);
  }
};

describe("進捗の停留所（短い並び）", () => {
  it("pos は並びの何番目かで、画面 id はステージのまま", async () => {
    const teamCode = "730001";
    await playTo(teamCode, "final");
    expect(await progressRows(teamCode)).toEqual([
      { pos: 1, view: "inbox", kind: "clear" },
      { pos: 1, view: "s2", kind: "entry" },
      { pos: 2, view: "s2", kind: "clear" },
      { pos: 2, view: "s3", kind: "entry" },
      { pos: 3, view: "s3", kind: "clear" },
      { pos: 3, view: "final", kind: "entry" },
    ]);
  });

  it("並びに無いステージのイベントは例外にせず積まない（並びにあるイベントは積む）", async () => {
    const teamCode = "730002";
    const at = "2026-10-31T01:00:00.000Z";
    const events = [
      gameEventSchema.parse({ type: "stage-entered", stage: "s1", at }),
      gameEventSchema.parse({ type: "stage-cleared", stage: "s4", at }),
      gameEventSchema.parse({ type: "stage-entered", stage: "s2", at }),
    ];
    await expect(recordGameProgress(env, teamCode, 0, events)).resolves.toBeUndefined();
    expect(await progressRows(teamCode)).toEqual([{ pos: 1, view: "s2", kind: "entry" }]);
  });

  it("並びに無いステージだけなら、何も積まない", async () => {
    const teamCode = "730003";
    const at = "2026-10-31T01:00:00.000Z";
    const events = [gameEventSchema.parse({ type: "stage-entered", stage: "s6", at })];
    await recordGameProgress(env, teamCode, 0, events);
    expect(await progressRows(teamCode)).toEqual([]);
  });

  it("画面が送る pos は最後の位置（Final）まで受け、その先は 400", async () => {
    const report = (pos: number) =>
      postJson("/api/progress", {
        teamCode: "730004",
        teamName: "短い班",
        pos,
        view: "final",
        kind: "entry",
        clientAt: "2026-10-31T01:00:00.000Z",
      });
    expect((await report(3)).status).toBe(200);
    expect((await report(4)).status).toBe(400);
  });

  it("順位: 先の停留所にいるチームが上、同じ停留所なら先に着いたチームが上", async () => {
    const [goal, early, late] = ["730011", "730012", "730013"];
    await playTo(goal, "final");
    await playTo(early, "s3");
    await playTo(late, "s3");
    const ids = await Promise.all([goal, early, late].map((code) => publicTeamId(code)));
    const response = await get("/api/progress/summary");
    expect(response.status).toBe(200);
    const { teams } = summaryTeamsSchema.parse(await response.json());
    const ours = teams.filter((team) => ids.includes(team.publicId));
    expect(ours.map((team) => [team.publicId, team.pos])).toEqual([
      [ids[0], 3],
      [ids[1], 2],
      [ids[2], 2],
    ]);
  });
});

describe("GM の画面が読む停留所（GET /api/progress/stops、短い並び）", () => {
  it("停留所の名前は並びの順で、ゴールは最後の位置", async () => {
    const response = await get("/api/progress/stops");
    expect(response.status).toBe(200);
    expect(progressStopsSchema.parse(await response.json())).toEqual({
      stops: ["Prologue", "S2", "S3", "Final"],
      goalPos: 3,
    });
  });
});

describe("表彰の集計（GET /api/gm/debrief/*、短い並び）", () => {
  it.each(["/api/gm/debrief/results", "/api/gm/debrief/handover"])(
    "%s は「このシナリオには集計が無い」と 501 で返し、集計を返さない",
    async (path) => {
      const response = await gmGet(path, ADMIN_TOKEN);
      expect(response.status).toBe(501);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const body = z
        .object({ message: z.string() })
        .strict()
        .parse(await response.json());
      expect(body.message).toBe("このシナリオには表彰の集計がありません。");
    },
  );

  it("トークンが無ければ、ほかの GM の経路と同じ 404（集計の有無も明かさない）", async () => {
    const response = await gmGet("/api/gm/debrief/results", null);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Not found");
  });

  it("未知の GM の経路は、トークンを通っていても 404 のまま", async () => {
    const response = await gmGet("/api/gm/debrief/unknown", ADMIN_TOKEN);
    expect(response.status).toBe(404);
  });
});

describe("並びに無いステージの操作（活動ログ）", () => {
  const activityOf = async (teamCode: string) => {
    const result = await env.PROGRESS_DB.prepare(
      "SELECT kind, view, meta FROM activity_events WHERE team_code = ? ORDER BY id",
    )
      .bind(teamCode)
      .all();
    return z
      .array(z.object({ kind: z.string(), view: z.string(), meta: z.string() }))
      .parse(result.results)
      .map((row) => ({
        ...row,
        stage: z.object({ stage: z.string() }).parse(JSON.parse(row.meta)).stage,
      }));
  };

  it("domain が拒むので適用されず、適用の行（提出・判定・クリア・前進）は積まれない", async () => {
    const teamCode = "730021";
    await playTo(teamCode, "s2");
    const before = await activityOf(teamCode);
    expect(before.some((row) => row.stage === "s1")).toBe(false);
    const start = await send(teamCode, command("s1.start"));
    const reply = await send(teamCode, command("s1.reply", { mailId: "m1", text: POLITE_REPLY }));
    const into = await send(teamCode, advance("s2", "s1"));
    expect([start.status, reply.status, into.status]).toEqual(["rejected", "rejected", "rejected"]);
    const added = (await activityOf(teamCode)).slice(before.length);
    // A rejected submission is kept as `game.rejected`, as for any stage the team is not on.
    expect(added.map((row) => [row.kind, row.stage])).toEqual([["game.rejected", "s1"]]);
  });
});
