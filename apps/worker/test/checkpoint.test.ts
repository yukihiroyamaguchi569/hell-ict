import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import {
  CHECKPOINT_ELAPSED_MAX_MS,
  CHECKPOINT_IDS_VERSION,
  checkpointStateSchema,
  httpErrorSchema,
  saveCheckpointResultSchema,
  stage5Patient,
} from "@hell-ict/domain";
import type { CheckpointBody, CheckpointState } from "@hell-ict/domain";
import { describe, expect, it } from "vitest";

import { handleCheckpointState, handleSaveCheckpoint } from "../src/index.js";
import { postJson } from "./support.js";

const now = "2026-09-03T10:00:00.000Z";
const later = "2026-09-03T10:05:00.000Z";

const body = (overrides: Partial<CheckpointBody> = {}): CheckpointBody => ({
  view: "s3",
  idsVersion: CHECKPOINT_IDS_VERSION,
  pos: 2,
  elapsedMs: 60_000,
  trap: { s3Used: false, s5Used: false },
  dataRevision: 0,
  data: { answer: "A" },
  ...overrides,
});

const saveRequest = (teamCode: string, command: unknown): Request =>
  new Request(`https://example.test/api/teams/${teamCode}/checkpoint`, {
    method: "POST",
    body: JSON.stringify(command),
  });

const save = (
  teamCode: string,
  command: {
    commandId: string;
    expectedRevision: number;
    body?: Partial<CheckpointBody>;
    rawBody?: unknown;
    flush?: boolean;
  },
  nowIso: string = now,
): Promise<Response> =>
  handleSaveCheckpoint(
    saveRequest(teamCode, {
      type: "save-checkpoint",
      commandId: command.commandId,
      expectedRevision: command.expectedRevision,
      body: command.rawBody ?? body(command.body),
      ...(command.flush === undefined ? {} : { flush: command.flush }),
    }),
    env,
    teamCode,
    nowIso,
  );

const load = async (teamCode: string, nowIso: string = now): Promise<CheckpointState> => {
  const response = await handleCheckpointState(env, teamCode, nowIso);
  expect(response.status).toBe(200);
  return checkpointStateSchema.parse(await response.json());
};

/** 冪等台帳の行数。PIIで弾いたときに1行も増えていないことを見るために使う。 */
const ledgerRows = (teamCode: string): Promise<number> =>
  runInDurableObject(env.TEAM_ROOM.getByName(teamCode), (_instance, state) => {
    const rows = state.storage.sql
      .exec("SELECT command_id FROM processed_checkpoint_commands")
      .toArray();
    return rows.length;
  });

const id = (suffix: string): string => `00000000-0000-4000-8000-000000000${suffix}`;

describe("チェックポイントAPI", () => {
  it("未保存のチームにはnullとserverNowを返す", async () => {
    const state = await load("500000");
    expect(state.checkpoint).toBeNull();
    expect(state.serverNow).toBe(now);
  });

  it("serverNowはISO 8601で返る（時刻を注入しない既定経路）", async () => {
    const response = await exports.default.fetch(
      // 入口ガードは同一オリジンGETをSec-Fetch-Siteで通す（ブラウザはGETにOriginを付けない）。
      new Request("https://example.test/api/teams/500001/checkpoint", {
        headers: { "Sec-Fetch-Site": "same-origin" },
      }),
    );
    expect(response.status).toBe(200);
    const state = checkpointStateSchema.parse(await response.json());
    expect(state.checkpoint).toBeNull();
    expect(Number.isNaN(Date.parse(state.serverNow))).toBe(false);
  });

  it("初回保存はexpectedRevision 0を受け付け、revision 1のsnapshotを返す", async () => {
    const response = await save("500002", { commandId: id("101"), expectedRevision: 0 });

    expect(response.status).toBe(200);
    const { snapshot } = saveCheckpointResultSchema.parse(await response.json());
    expect(snapshot).toEqual({ teamCode: "500002", revision: 1, savedAt: now, body: body() });
    await expect(load("500002")).resolves.toMatchObject({ checkpoint: snapshot });
  });

  it("POSTルートが配線されている", async () => {
    const response = await postJson("/api/teams/500003/checkpoint", {
      type: "save-checkpoint",
      commandId: id("102"),
      expectedRevision: 0,
      body: body(),
    });

    expect(response.status).toBe(200);
    const { snapshot } = saveCheckpointResultSchema.parse(await response.json());
    expect(snapshot.revision).toBe(1);
  });

  it("同じcommandId・同じ本文の再送は状態を進めず同じsnapshotを返す", async () => {
    const first = await save("500004", { commandId: id("103"), expectedRevision: 0 });
    const firstResult = saveCheckpointResultSchema.parse(await first.json());

    const again = await save("500004", { commandId: id("103"), expectedRevision: 0 }, later);

    expect(again.status).toBe(200);
    await expect(again.json()).resolves.toEqual(firstResult);
    const state = await load("500004");
    expect(state.checkpoint?.revision).toBe(1);
    expect(state.checkpoint?.body.pos).toBe(2);
  });

  it("同じcommandIdで別の本文を送ると409 conflictで、状態も動かない", async () => {
    // commandIdは冪等キーだが内容とは結びついていない。元の結果をそのまま返すと、
    // クライアントは保存したつもりの状態が入っていないことに気づけない。
    await save("500005", { commandId: id("104"), expectedRevision: 0 });

    const swapped = await save(
      "500005",
      { commandId: id("104"), expectedRevision: 0, body: { pos: 7 } },
      later,
    );

    expect(swapped.status).toBe(409);
    expect(httpErrorSchema.parse(await swapped.json()).code).toBe("conflict");
    await expect(load("500005")).resolves.toMatchObject({
      checkpoint: { revision: 1, body: { pos: 2 } },
    });
  });

  it("上書き済みのcommandIdの再送は409で拒否し、古いbodyを復活させない", async () => {
    await save("500023", { commandId: id("127"), expectedRevision: 0, body: { pos: 1 } });
    await save("500023", { commandId: id("128"), expectedRevision: 1, body: { pos: 5 } }, later);

    const stale = await save("500023", {
      commandId: id("127"),
      expectedRevision: 0,
      body: { pos: 1 },
    });

    expect(stale.status).toBe(409);
    expect(httpErrorSchema.parse(await stale.json()).code).toBe("conflict");
    await expect(load("500023")).resolves.toMatchObject({
      checkpoint: { revision: 2, body: { pos: 5 } },
    });
  });

  it("revisionが一致しない保存は409で拒否し、状態を変えない", async () => {
    await save("500005", { commandId: id("104"), expectedRevision: 0 });

    const conflict = await save("500005", {
      commandId: id("105"),
      expectedRevision: 0,
      body: { pos: 5 },
    });

    expect(conflict.status).toBe(409);
    expect(httpErrorSchema.parse(await conflict.json()).code).toBe("conflict");
    const state = await load("500005");
    expect(state.checkpoint?.revision).toBe(1);
    expect(state.checkpoint?.body.pos).toBe(2);
  });

  it("conflictで拒否されたcommandIdは台帳に残らず、正しいrevisionで再送すれば成功する", async () => {
    await save("500015", { commandId: id("115"), expectedRevision: 0 });
    const retried = id("116");
    const conflict = await save("500015", {
      commandId: retried,
      expectedRevision: 0,
      body: { pos: 5 },
    });
    expect(conflict.status).toBe(409);

    // 台帳へ書かれていれば、この再送は保存済み結果（conflict時のsnapshot）を
    // 返すか失敗する。状態更新と台帳が同じトランザクションで巻き戻る保証を固定する。
    const accepted = await save(
      "500015",
      { commandId: retried, expectedRevision: 1, body: { pos: 5 } },
      later,
    );

    expect(accepted.status).toBe(200);
    await expect(load("500015")).resolves.toMatchObject({
      checkpoint: { revision: 2, savedAt: later, body: { pos: 5 } },
    });
  });

  it("発動済みの罠をfalseへ戻す保存は409で拒否し、保存されない", async () => {
    await save("500006", {
      commandId: id("106"),
      expectedRevision: 0,
      body: { trap: { s3Used: true, s5Used: false } },
    });

    const regression = await save("500006", {
      commandId: id("107"),
      expectedRevision: 1,
      body: { pos: 6, trap: { s3Used: false, s5Used: false } },
    });

    expect(regression.status).toBe(409);
    const rejected = httpErrorSchema.parse(await regression.json());
    expect(rejected.message).toContain("罠");
    expect(rejected.code).toBe("trap-regression");
    const state = await load("500006");
    expect(state.checkpoint?.revision).toBe(1);
    expect(state.checkpoint?.body.trap).toEqual({ s3Used: true, s5Used: false });
    expect(state.checkpoint?.body.pos).toBe(2);
  });

  it("経過時間を巻き戻す保存は409で拒否し、保存されない", async () => {
    await save("500017", {
      commandId: id("117"),
      expectedRevision: 0,
      body: { elapsedMs: 60_000 },
    });

    const regression = await save("500017", {
      commandId: id("118"),
      expectedRevision: 1,
      body: { pos: 6, elapsedMs: 30_000 },
    });

    expect(regression.status).toBe(409);
    const rejected = httpErrorSchema.parse(await regression.json());
    expect(rejected.message).toContain("経過時間");
    expect(rejected.code).toBe("elapsed-regression");
    const state = await load("500017");
    expect(state.checkpoint).toMatchObject({ revision: 1, body: { elapsedMs: 60_000, pos: 2 } });
  });

  it("進行位置を巻き戻す保存は409で拒否し、保存されない", async () => {
    await save("500019", { commandId: id("121"), expectedRevision: 0, body: { pos: 4 } });

    const regression = await save("500019", {
      commandId: id("122"),
      expectedRevision: 1,
      body: { pos: 3, elapsedMs: 120_000 },
    });

    expect(regression.status).toBe(409);
    const rejected = httpErrorSchema.parse(await regression.json());
    expect(rejected.message).toContain("進行位置");
    expect(rejected.code).toBe("pos-regression");
    const state = await load("500019");
    expect(state.checkpoint).toMatchObject({ revision: 1, body: { pos: 4, elapsedMs: 60_000 } });
  });

  it("同じposのままviewだけ切り替える保存はできる", async () => {
    await save("500020", {
      commandId: id("123"),
      expectedRevision: 0,
      body: { pos: 4, view: "unlock" },
    });

    const next = await save(
      "500020",
      {
        commandId: id("124"),
        expectedRevision: 1,
        body: { pos: 4, view: "s3" },
      },
      later,
    );

    expect(next.status).toBe(200);
    await expect(load("500020")).resolves.toMatchObject({
      checkpoint: { revision: 2, body: { pos: 4, view: "s3" } },
    });
  });

  it("経過時間が同値なら保存できる", async () => {
    await save("500018", {
      commandId: id("119"),
      expectedRevision: 0,
      body: { elapsedMs: 60_000 },
    });

    const next = await save(
      "500018",
      { commandId: id("120"), expectedRevision: 1, body: { pos: 4, elapsedMs: 60_000 } },
      later,
    );

    expect(next.status).toBe(200);
    await expect(load("500018")).resolves.toMatchObject({
      checkpoint: { revision: 2, body: { pos: 4, elapsedMs: 60_000 } },
    });
  });

  it("罠の状態を保ったまま次のチェックポイントは保存できる", async () => {
    await save("500007", {
      commandId: id("108"),
      expectedRevision: 0,
      body: { trap: { s3Used: true, s5Used: false } },
    });

    const next = await save(
      "500007",
      {
        commandId: id("109"),
        expectedRevision: 1,
        body: { pos: 3, trap: { s3Used: true, s5Used: true } },
      },
      later,
    );

    expect(next.status).toBe(200);
    const state = await load("500007");
    expect(state.checkpoint).toMatchObject({ revision: 2, savedAt: later, body: { pos: 3 } });
  });

  it("dataが上限を超える保存は400で拒否し、保存されない", async () => {
    const response = await save("500008", {
      commandId: id("110"),
      expectedRevision: 0,
      body: { data: { blob: "x".repeat(64 * 1024) } },
    });

    expect(response.status).toBe(400);
    expect(httpErrorSchema.parse(await response.json()).message).toContain("大きすぎます");
    await expect(load("500008")).resolves.toMatchObject({ checkpoint: null });
  });

  it.each([
    { label: "viewが既知の画面idでない", body: { view: "Stage_3" } },
    { label: "posの範囲外", body: { pos: 8 } },
    { label: "elapsedMsの負値", body: { elapsedMs: -1 } },
  ])("$labelは400で拒否し、保存されない", async ({ body: overrides }) => {
    const teamCode = "500009";
    const response = await save(teamCode, {
      commandId: id("111"),
      expectedRevision: 0,
      rawBody: { ...body(), ...overrides },
    });

    expect(response.status).toBe(400);
    expect(httpErrorSchema.parse(await response.json()).message).not.toContain("大きすぎます");
    await expect(load(teamCode)).resolves.toMatchObject({ checkpoint: null });
  });

  it("JSONにならない数値（1e400）を含む保存は400で拒否し、保存されない", async () => {
    // JSON.stringifyでは作れない値なので、本文を生のJSONテキストで組み立てる。
    const raw = `{"type":"save-checkpoint","commandId":"${id("125")}","expectedRevision":0,"body":{"view":"s3","pos":2,"elapsedMs":60000,"trap":{"s3Used":false,"s5Used":false},"data":{"score":1e400}}}`;
    const response = await handleSaveCheckpoint(
      new Request("https://example.test/api/teams/500021/checkpoint", {
        method: "POST",
        body: raw,
      }),
      env,
      "500021",
      now,
    );

    expect(response.status).toBe(400);
    expect(httpErrorSchema.parse(await response.json()).message).not.toContain("大きすぎます");
    await expect(load("500021")).resolves.toMatchObject({ checkpoint: null });
  });

  it("入れ子のdataは保存して復元しても同じ形で返る", async () => {
    const data = { quiz: { answers: ["A", "B"], done: true }, notes: [1, null, { memo: "x" }] };
    const response = await save("500022", {
      commandId: id("126"),
      expectedRevision: 0,
      body: { data },
    });

    expect(response.status).toBe(200);
    const state = await load("500022");
    expect(state.checkpoint?.body.data).toEqual(data);
  });

  it("深すぎるdataは例外にならず400で拒否し、保存されない", async () => {
    // 再帰schemaへ渡すとRangeErrorになる深さ。500エラーではなく400になることを固定する。
    // JSON.stringify は再帰で書き出すので、この深さではテストの側がスタックを使い切る
    // （@cloudflare/vitest-plugin の workerd を CI の Linux で動かしたとき）。入れ子は文字列で組み立てる。
    const depth = 5000;
    const envelope = JSON.stringify({
      type: "save-checkpoint",
      commandId: id("129"),
      expectedRevision: 0,
      body: body({ data: { deep: "__DEEP__" } }),
    });
    const raw = envelope.replace('"__DEEP__"', "[".repeat(depth) + "]".repeat(depth));
    const response = await handleSaveCheckpoint(
      new Request("https://example.test/api/teams/500024/checkpoint", {
        method: "POST",
        body: raw,
      }),
      env,
      "500024",
      now,
    );

    expect(response.status).toBe(400);
    expect(httpErrorSchema.parse(await response.json()).message).not.toContain("大きすぎます");
    await expect(load("500024")).resolves.toMatchObject({ checkpoint: null });
  });

  it("elapsedMsが上限を超える保存は400で拒否し、その後の正常な保存は妨げない", async () => {
    const tooLong = await save("500025", {
      commandId: id("130"),
      expectedRevision: 0,
      body: { elapsedMs: CHECKPOINT_ELAPSED_MAX_MS + 1 },
    });

    expect(tooLong.status).toBe(400);
    await expect(load("500025")).resolves.toMatchObject({ checkpoint: null });

    const ok = await save("500025", {
      commandId: id("131"),
      expectedRevision: 0,
      body: { elapsedMs: CHECKPOINT_ELAPSED_MAX_MS },
    });

    expect(ok.status).toBe(200);
    await expect(load("500025")).resolves.toMatchObject({
      checkpoint: { revision: 1, body: { elapsedMs: CHECKPOINT_ELAPSED_MAX_MS } },
    });
  });

  const postRaw = (teamCode: string, raw: string, headers?: HeadersInit): Promise<Response> =>
    handleSaveCheckpoint(
      new Request(`https://example.test/api/teams/${teamCode}/checkpoint`, {
        method: "POST",
        body: raw,
        headers,
      }),
      env,
      teamCode,
      now,
    );

  const rawCommand = (commandId: string, dataBytes: number): string =>
    JSON.stringify({
      type: "save-checkpoint",
      commandId,
      expectedRevision: 0,
      body: { ...body(), data: { blob: "x".repeat(dataBytes) } },
    });

  it("Content-Lengthが上限を超えていれば、本文を展開せず413で拒否する", async () => {
    // 本文自体は小さい。ヘッダーの申告だけで短絡することを固定する。
    const response = await postRaw("500027", rawCommand(id("133"), 10), {
      "Content-Length": String(100 * 1024),
    });

    expect(response.status).toBe(413);
    expect(httpErrorSchema.parse(await response.json()).message).toContain("大きすぎます");
    await expect(load("500027")).resolves.toMatchObject({ checkpoint: null });
  });

  it("Content-Lengthを小さく偽装した巨大な本文も413で拒否する", async () => {
    const response = await postRaw("500028", rawCommand(id("134"), 100 * 1024), {
      "Content-Length": "10",
    });

    expect(response.status).toBe(413);
    await expect(load("500028")).resolves.toMatchObject({ checkpoint: null });
  });

  it("Content-Lengthが無い巨大な本文も413で拒否する", async () => {
    const response = await postRaw("500029", rawCommand(id("135"), 100 * 1024));

    expect(response.status).toBe(413);
    await expect(load("500029")).resolves.toMatchObject({ checkpoint: null });
  });

  it("JSONとして壊れた本文は400で拒否する", async () => {
    const response = await handleSaveCheckpoint(
      new Request("https://example.test/api/teams/500010/checkpoint", {
        method: "POST",
        body: "{",
      }),
      env,
      "500010",
      now,
    );

    expect(response.status).toBe(400);
    await expect(load("500010")).resolves.toMatchObject({ checkpoint: null });
  });

  it("適用済みのcommandIdは、最新revisionで再送しても再適用されない", async () => {
    const teamCode = "500016";
    const commandIds = Array.from({ length: 21 }, (_, index) => id(String(200 + index)));
    // noUncheckedIndexedAccess下では要素がstring | undefinedになる。長さは自明だが、
    // non-null assertionを使わずに取り出す。
    const commandIdAt = (index: number): string => {
      const value = commandIds[index];
      if (value === undefined) throw new Error("unexpected");
      return value;
    };
    for (const [index, commandId] of commandIds.entries()) {
      const response = await save(teamCode, {
        commandId,
        expectedRevision: index,
        body: { pos: Math.min(index, 7) },
      });
      expect(response.status).toBe(200);
    }

    // 台帳は剪定しない。1行あたり数十バイトなので、120分の研修では膨らまない。
    const rows = await runInDurableObject(env.TEAM_ROOM.getByName(teamCode), (_instance, state) =>
      state.storage.sql
        .exec("SELECT count(*) AS count FROM processed_checkpoint_commands")
        .toArray(),
    );
    expect(rows[0]?.count).toBe(21);

    // 最古のcommandIdを最新revisionで再送しても、古いbodyは再適用されない。
    const stale = await save(teamCode, {
      commandId: commandIdAt(0),
      expectedRevision: 21,
      body: { pos: 0 },
    });
    expect(stale.status).toBe(409);
    expect(httpErrorSchema.parse(await stale.json()).code).toBe("conflict");
    await expect(load(teamCode)).resolves.toMatchObject({
      checkpoint: { revision: 21, body: { pos: 7 } },
    });

    // 直前の保存の再送（同じ本文）は、状態を進めず現在のsnapshotを返す。
    const kept = await save(teamCode, {
      commandId: commandIdAt(20),
      expectedRevision: 20,
      body: { pos: 7 },
    });
    expect(kept.status).toBe(200);
    const { snapshot } = saveCheckpointResultSchema.parse(await kept.json());
    expect(snapshot).toMatchObject({ revision: 21, body: { pos: 7 } });
    await expect(load(teamCode)).resolves.toMatchObject({ checkpoint: snapshot });
  });

  it("台帳の行が壊れていたら503で止め、再適用も状態変更もしない", async () => {
    const teamCode = "500026";
    const commandId = id("132");
    await save(teamCode, { commandId, expectedRevision: 0, body: { pos: 3 } });

    await runInDurableObject(env.TEAM_ROOM.getByName(teamCode), (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE processed_checkpoint_commands SET revision = ? WHERE command_id = ?",
        "broken",
        commandId,
      );
    });

    const response = await save(teamCode, { commandId, expectedRevision: 0, body: { pos: 3 } });

    expect(response.status).toBe(503);
    await expect(load(teamCode)).resolves.toMatchObject({
      checkpoint: { revision: 1, body: { pos: 3 } },
    });
  });

  it("チームごとにチェックポイントが分離される", async () => {
    await save("500011", { commandId: id("112"), expectedRevision: 0, body: { pos: 1 } });
    await save("500012", { commandId: id("113"), expectedRevision: 0, body: { pos: 6 } });

    const first = await load("500011");
    const second = await load("500012");
    expect(first.checkpoint).toMatchObject({ teamCode: "500011", body: { pos: 1 } });
    expect(second.checkpoint).toMatchObject({ teamCode: "500012", body: { pos: 6 } });
  });

  it("同じcommandIdでも別チームなら独立して保存できる", async () => {
    const shared = id("114");
    await save("500013", { commandId: shared, expectedRevision: 0, body: { pos: 1 } });
    const other = await save("500014", {
      commandId: shared,
      expectedRevision: 0,
      body: { pos: 4 },
    });

    expect(other.status).toBe(200);
    await expect(load("500014")).resolves.toMatchObject({
      checkpoint: { teamCode: "500014", body: { pos: 4 } },
    });
  });
  describe("dataのPIIゲート", () => {
    // チェックポイントのdataは復帰時にそのまま画面へ戻す正典データなので、活動ログの
    // ようなredactionではなく拒否に倒す。DOへ触れる前に止まることまで確認する。
    it("入れ子の値に混ざったPIIは422でブロックし、何も保存しない", async () => {
      const teamCode = "500130";
      const before = await load(teamCode);
      expect(before.checkpoint).toBeNull();

      const response = await save(teamCode, {
        commandId: id("130"),
        expectedRevision: 0,
        body: { data: { memo: { deep: `${stage5Patient.name}さんの件` } } },
      });

      expect(response.status).toBe(422);
      expect(httpErrorSchema.parse(await response.json()).code).toBe("pii_blocked");
      // チェックポイントも台帳（processed_checkpoint_commands）も動いていない。
      await expect(load(teamCode)).resolves.toMatchObject({ checkpoint: null });
      await expect(ledgerRows(teamCode)).resolves.toBe(0);
    });

    it("キーに置かれたPIIも422でブロックする", async () => {
      const teamCode = "500131";
      const response = await save(teamCode, {
        commandId: id("131"),
        expectedRevision: 0,
        body: { data: { [`${stage5Patient.name}さん`]: "A" } },
      });

      expect(response.status).toBe(422);
      expect(httpErrorSchema.parse(await response.json()).code).toBe("pii_blocked");
      await expect(load(teamCode)).resolves.toMatchObject({ checkpoint: null });
      await expect(ledgerRows(teamCode)).resolves.toBe(0);
    });

    it("PIIを含まないdataは従来どおり保存できる", async () => {
      const teamCode = "500132";
      const response = await save(teamCode, {
        commandId: id("132"),
        expectedRevision: 0,
        body: { data: { memo: { deep: "ただのメモ" }, list: [1, 2, 3] } },
      });

      expect(response.status).toBe(200);
      await expect(load(teamCode)).resolves.toMatchObject({
        checkpoint: { revision: 1, body: { data: { memo: { deep: "ただのメモ" } } } },
      });
    });
  });
  describe("離脱時のflush", () => {
    // keepaliveは応答を待てないため、送信中の通常保存が先に確定していても、
    // 後から着いた罠フラグを409で捨てない（単調マージで確定させる）。
    it("送信中の通常保存が先に確定した後でも、古いexpectedRevisionのflushが通る", async () => {
      const teamCode = "500140";
      const first = await save(teamCode, {
        commandId: id("140"),
        expectedRevision: 0,
        body: { pos: 3, elapsedMs: 5000, trap: { s3Used: false, s5Used: false } },
      });
      expect(first.status).toBe(200);

      // ここでrevisionは1。離脱時のflushはrevision 0のまま投げられる。
      const flushed = await save(teamCode, {
        commandId: id("141"),
        expectedRevision: 0,
        body: { pos: 2, elapsedMs: 1000, trap: { s3Used: true, s5Used: false } },
        flush: true,
      });

      expect(flushed.status).toBe(200);
      const state = await load(teamCode);
      expect(state.checkpoint).toMatchObject({
        revision: 2,
        // 罠は残り、posとelapsedMsは後退しない。
        body: { pos: 3, elapsedMs: 5000, trap: { s3Used: true, s5Used: false } },
      });
    });

    it("flushでも冪等台帳は通常どおり働き、再送は状態を進めない", async () => {
      const teamCode = "500141";
      await save(teamCode, { commandId: id("142"), expectedRevision: 0 });
      const flushId = id("143");
      const flushed = await save(teamCode, {
        commandId: flushId,
        expectedRevision: 0,
        body: { trap: { s3Used: true, s5Used: false } },
        flush: true,
      });
      expect(flushed.status).toBe(200);

      const resent = await save(teamCode, {
        commandId: flushId,
        expectedRevision: 0,
        body: { trap: { s3Used: true, s5Used: false } },
        flush: true,
      });
      expect(resent.status).toBe(200);
      await expect(load(teamCode)).resolves.toMatchObject({ checkpoint: { revision: 2 } });
    });

    it("flushを付けなければ従来どおり409 conflict", async () => {
      const teamCode = "500142";
      await save(teamCode, { commandId: id("144"), expectedRevision: 0 });
      const stale = await save(teamCode, { commandId: id("145"), expectedRevision: 0 });
      expect(stale.status).toBe(409);
      expect(httpErrorSchema.parse(await stale.json()).code).toBe("conflict");
    });
  });
  describe("dataRevision", () => {
    it("GETの応答にdataRevisionが含まれる", async () => {
      const teamCode = "500160";
      await save(teamCode, {
        commandId: id("160"),
        expectedRevision: 0,
        body: { dataRevision: 3 },
      });
      const state = await load(teamCode);
      expect(state.checkpoint).toMatchObject({ body: { dataRevision: 3 } });
    });

    it("dataRevisionを送らない古いクライアントは0として扱う", async () => {
      const teamCode = "500161";
      await save(teamCode, {
        commandId: id("161"),
        expectedRevision: 0,
        rawBody: {
          view: "s3",
          pos: 2,
          elapsedMs: 1000,
          trap: { s3Used: false, s5Used: false },
          data: {},
        },
      });
      await expect(load(teamCode)).resolves.toMatchObject({
        checkpoint: { body: { dataRevision: 0 } },
      });
    });

    it("通常保存でdataRevisionを巻き戻すと409 data-regression", async () => {
      const teamCode = "500162";
      await save(teamCode, {
        commandId: id("162"),
        expectedRevision: 0,
        body: { dataRevision: 5 },
      });
      const stale = await save(teamCode, {
        commandId: id("163"),
        expectedRevision: 1,
        body: { dataRevision: 4 },
      });
      expect(stale.status).toBe(409);
      expect(httpErrorSchema.parse(await stale.json()).code).toBe("data-regression");
      await expect(load(teamCode)).resolves.toMatchObject({
        checkpoint: { body: { dataRevision: 5 } },
      });
    });

    it("同一posの古いflushはdataを巻き戻さない", async () => {
      const teamCode = "500163";
      // 罰の進行中を保存した状態。
      await save(teamCode, {
        commandId: id("164"),
        expectedRevision: 0,
        body: { pos: 3, dataRevision: 5, data: { s3Penalty: "in-progress" } },
      });

      // 古いタブが離脱時に投げるflush（同じpos・古いdataRevision）。
      const flushed = await save(teamCode, {
        commandId: id("165"),
        expectedRevision: 0,
        body: { pos: 3, dataRevision: 2, data: { s3Penalty: "none" } },
        flush: true,
      });

      expect(flushed.status).toBe(200);
      await expect(load(teamCode)).resolves.toMatchObject({
        checkpoint: { body: { dataRevision: 5, data: { s3Penalty: "in-progress" } } },
      });
    });

    it("同一posでdataRevisionが新しいflushは採用される", async () => {
      const teamCode = "500164";
      await save(teamCode, {
        commandId: id("166"),
        expectedRevision: 0,
        body: { pos: 3, dataRevision: 5, data: { s3Penalty: "in-progress" } },
      });

      const flushed = await save(teamCode, {
        commandId: id("167"),
        expectedRevision: 0,
        body: { pos: 3, dataRevision: 9, data: { s3Penalty: "done" } },
        flush: true,
      });

      expect(flushed.status).toBe(200);
      await expect(load(teamCode)).resolves.toMatchObject({
        checkpoint: { body: { dataRevision: 9, data: { s3Penalty: "done" } } },
      });
    });
  });
});

/**
 * 2026-09-06の内部名振り直し（Issue #118）より前に保存されたsnapshotが、
 * Durable Objectの読み出しで新名へ読み替えられることを見る。旧名のままstrictな
 * schemaへ渡すと例外になり、そのチームは復帰できないままリセットを待つことになる。
 */
describe("チェックポイント: 旧名で保存された行の読み出し", () => {
  /** 保存済みJSONを、振り直し前の形（trap.s4Used・data.s35Summary）へ差し替える。 */
  const writeLegacySnapshot = (
    teamCode: string,
    view: string,
    overrides: Record<string, unknown> = {},
  ): Promise<void> =>
    runInDurableObject(env.TEAM_ROOM.getByName(teamCode), (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE checkpoint_state SET snapshot = ? WHERE id = 1",
        JSON.stringify({
          teamCode,
          revision: 1,
          savedAt: now,
          body: {
            view,
            pos: 4,
            elapsedMs: 60_000,
            trap: { s3Used: true, s4Used: true },
            dataRevision: 2,
            data: { s3Penalty: "done", s4Penalty: "in-progress", s35Summary: "done" },
            ...overrides,
          },
        }),
      );
    });

  it.each([
    ["s35", "s4", "500170"],
    ["s4", "s5", "500171"],
    ["s5", "s6", "500172"],
  ])("旧 %s のチェックポイントを新 %s として返す", async (before, after, teamCode) => {
    await save(teamCode, { commandId: id(teamCode.slice(3)), expectedRevision: 0 });
    await writeLegacySnapshot(teamCode, before);

    await expect(load(teamCode)).resolves.toMatchObject({
      checkpoint: {
        body: {
          view: after,
          trap: { s3Used: true, s5Used: true },
          data: { s3Penalty: "done", s5Penalty: "in-progress", s4Summary: "done" },
        },
      },
    });
  });

  it.each([
    ["trapを持たない", { trap: undefined }, { s3Used: false, s5Used: false }, "500190"],
    ["s3Usedだけ持つ", { trap: { s3Used: true } }, { s3Used: true, s5Used: false }, "500191"],
    ["trapが空", { trap: {} }, { s3Used: false, s5Used: false }, "500192"],
  ])(
    "罠フラグが%sの旧snapshotでも、両キーを揃えて復帰できる",
    async (_name, overrides, expected, teamCode) => {
      await save(teamCode, { commandId: id(teamCode.slice(3)), expectedRevision: 0 });
      await writeLegacySnapshot(teamCode, "s5", overrides);

      await expect(load(teamCode)).resolves.toMatchObject({
        checkpoint: { body: { view: "s6", idsVersion: CHECKPOINT_IDS_VERSION, trap: expected } },
      });
    },
  );

  it.each([
    ["null", null, "500200"],
    ["配列", [], "500201"],
    ["文字列", "trap", "500202"],
  ])(
    "trapが%s（存在するがオブジェクトでない）旧snapshotは補完せず、読み出しで不正として扱う",
    async (_name, trap, teamCode) => {
      await save(teamCode, { commandId: id(teamCode.slice(3)), expectedRevision: 0 });
      await writeLegacySnapshot(teamCode, "s5", { trap });

      const response = await handleCheckpointState(env, teamCode, now);
      expect(response.status).toBe(503);
    },
  );

  it("dataを持たない旧snapshotでも、空dataを補って復帰できる", async () => {
    const teamCode = "500193";
    await save(teamCode, { commandId: id("193"), expectedRevision: 0 });
    await writeLegacySnapshot(teamCode, "s4", { data: undefined });

    await expect(load(teamCode)).resolves.toMatchObject({
      checkpoint: { body: { view: "s5", data: {} } },
    });
  });

  it.each([
    [1, "500194"],
    ["2", "500195"],
    [null, "500196"],
  ])(
    "版マーカーが %s のsnapshotは読み替えず、読み出しで不正として扱う",
    async (idsVersion, teamCode) => {
      await save(teamCode, { commandId: id(teamCode.slice(3)), expectedRevision: 0 });
      await writeLegacySnapshot(teamCode, "s4", { idsVersion });

      // schemaがz.literal(2)で弾き、DOのparseが例外になる＝Workerは503へ倒す。
      const response = await handleCheckpointState(env, teamCode, now);
      expect(response.status).toBe(503);
    },
  );

  it("読み替えた状態の上へ、新名の保存をそのまま重ねられる", async () => {
    const teamCode = "500173";
    await save(teamCode, { commandId: id("280"), expectedRevision: 0 });
    await writeLegacySnapshot(teamCode, "s35");

    // 読み替えたのはキーだけでなく値も。発動済みの罠をfalseへ戻す保存は弾かれる。
    const regression = await save(
      teamCode,
      { commandId: id("282"), expectedRevision: 1, body: { view: "s5", pos: 5 } },
      later,
    );
    expect(regression.status).toBe(409);
    expect(httpErrorSchema.parse(await regression.json()).code).toBe("trap-regression");

    const response = await save(
      teamCode,
      {
        commandId: id("281"),
        expectedRevision: 1,
        body: {
          view: "s5",
          pos: 5,
          trap: { s3Used: true, s5Used: true },
          dataRevision: 3,
          data: { s3Penalty: "done", s5Penalty: "done", s4Summary: "done" },
        },
      },
      later,
    );

    expect(response.status).toBe(200);
    // 読み替えた罠フラグはそのまま不変条件の基準になる（発動済みは保存要求で戻せない）。
    await expect(load(teamCode)).resolves.toMatchObject({
      checkpoint: { revision: 2, body: { view: "s5", trap: { s3Used: true, s5Used: true } } },
    });
  });
});

/**
 * デプロイ後も開いたままの旧タブ（旧UI）からのPOST。旧UIは保存の失敗を通知せず進むので、
 * 400で弾くとリロードでデプロイ前の状態まで巻き戻る。入口で新体系へ直して受理する。
 */
describe("チェックポイント: 旧UIのタブから届く旧形式のPOST", () => {
  /** 版マーカーを持たない、振り直し前の形のbody。 */
  const legacyPostBody = (view: string) => ({
    view,
    pos: 4,
    elapsedMs: 60_000,
    trap: { s3Used: true, s4Used: false },
    dataRevision: 1,
    data: { s3Penalty: "done", s4Penalty: "in-progress", s35Summary: "submitted" },
  });

  it.each([
    ["s35", "s4", "500180"],
    ["s4", "s5", "500181"],
    ["s5", "s6", "500182"],
  ])(
    "旧形式のbody（view %s）を200で受理し、新名 %s で読み戻せる",
    async (before, after, teamCode) => {
      const response = await save(teamCode, {
        commandId: id(teamCode.slice(3)),
        expectedRevision: 0,
        rawBody: legacyPostBody(before),
      });

      expect(response.status).toBe(200);
      await expect(load(teamCode)).resolves.toMatchObject({
        checkpoint: {
          revision: 1,
          body: {
            view: after,
            idsVersion: CHECKPOINT_IDS_VERSION,
            trap: { s3Used: true, s5Used: false },
            data: { s3Penalty: "done", s5Penalty: "in-progress", s4Summary: "submitted" },
          },
        },
      });
    },
  );

  it("同じ旧形式のbodyの再送は、指紋が一致して状態を進めない", async () => {
    const teamCode = "500183";
    const commandId = id("183");
    const first = await save(teamCode, {
      commandId,
      expectedRevision: 0,
      rawBody: legacyPostBody("s5"),
    });
    expect(first.status).toBe(200);

    const resent = await save(teamCode, {
      commandId,
      expectedRevision: 0,
      rawBody: legacyPostBody("s5"),
    });

    expect(resent.status).toBe(200);
    const { snapshot } = saveCheckpointResultSchema.parse(await resent.json());
    expect(snapshot.revision).toBe(1);
    expect(snapshot.body.view).toBe("s6");
  });

  it.each([
    ["trapを持たない", "trap", { s3Used: false, s5Used: false }, "500185"],
    ["s3Usedだけ持つ", { s3Used: true }, { s3Used: true, s5Used: false }, "500186"],
    ["trapが空", {}, { s3Used: false, s5Used: false }, "500187"],
  ])(
    "罠フラグが%sの旧形式POSTでも、両キーを揃えて200で保存する",
    async (_name, trap, expected, teamCode) => {
      const raw: Record<string, unknown> = legacyPostBody("s5");
      if (trap === "trap") delete raw.trap;
      else raw.trap = trap;

      const response = await save(teamCode, {
        commandId: id(teamCode.slice(3)),
        expectedRevision: 0,
        rawBody: raw,
      });

      expect(response.status).toBe(200);
      await expect(load(teamCode)).resolves.toMatchObject({
        checkpoint: { body: { view: "s6", idsVersion: CHECKPOINT_IDS_VERSION, trap: expected } },
      });
    },
  );

  it.each([
    ["null", null, "500203"],
    ["配列", [], "500204"],
    ["文字列", "trap", "500205"],
  ])(
    "trapが%s（存在するがオブジェクトでない）旧形式POSTは補完せず400で弾く",
    async (_name, trap, teamCode) => {
      const response = await save(teamCode, {
        commandId: id(teamCode.slice(3)),
        expectedRevision: 0,
        rawBody: { ...legacyPostBody("s5"), trap },
      });

      expect(response.status).toBe(400);
    },
  );

  it("dataを持たない旧形式POSTでも、空dataを補って200で保存する", async () => {
    const raw: Record<string, unknown> = legacyPostBody("s4");
    delete raw.data;

    const response = await save("500188", {
      commandId: id("188"),
      expectedRevision: 0,
      rawBody: raw,
    });

    expect(response.status).toBe(200);
    await expect(load("500188")).resolves.toMatchObject({
      checkpoint: { body: { view: "s5", data: {} } },
    });
  });

  it.each([
    [1, "500196"],
    ["2", "500197"],
    [null, "500198"],
  ])("版マーカーが %s のPOSTは読み替えず400で弾く", async (idsVersion, teamCode) => {
    const response = await save(teamCode, {
      commandId: id(teamCode.slice(3)),
      expectedRevision: 0,
      rawBody: { ...legacyPostBody("s4"), idsVersion },
    });

    expect(response.status).toBe(400);
  });

  it("旧形式でも画面idそのものが未知なら従来どおり400で弾く", async () => {
    const response = await save("500184", {
      commandId: id("184"),
      expectedRevision: 0,
      rawBody: { ...legacyPostBody("s99"), view: "s99" },
    });

    expect(response.status).toBe(400);
  });
});
