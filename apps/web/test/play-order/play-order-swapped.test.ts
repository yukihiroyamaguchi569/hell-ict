import type { TeamGameViewState } from "@hell-ict/domain";
import { describe, expect, it, vi } from "vitest";

import { raceElapsedMs } from "../../src/shell/shell-view.js";
import { START_MS } from "../fakes.js";
import { advanceFromClearedPrologue, instant, viewWith } from "./play-order-cases.js";

/** A scenario that plays Stage 2 before Stage 1. */
const steps = vi.hoisted(() => ["prologue", "s2", "s1", "s3", "s4", "s5", "s6", "final"] as const);

vi.mock("@hell-ict/content", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scenarioSteps: steps,
}));

const S2_ENTERED_MS = START_MS + 60_000;
const S1_STARTED_MS = START_MS + 300_000;

const S1: NonNullable<TeamGameViewState["s1"]> = {
  stageStartedAt: S1_STARTED_MS,
  round: 1,
  roundStartedAt: S1_STARTED_MS,
  r3Try: 0,
  doneIds: [],
  curt: [],
  pasted: [],
  memoReplied: false,
  status: { phase: "playing" },
};

describe("入れ替えた並び（Stage 2 → Stage 1）", () => {
  it("着任をクリアしたら advance {prologue→s2} を送る", async () => {
    const { commands, stage } = await advanceFromClearedPrologue();
    expect(commands.filter((command) => command.type === "advance")).toMatchObject([
      { from: "prologue", to: "s2" },
    ]);
    expect(stage).toBe("s2");
  });

  it("レースの時計は Stage 2 に入った時刻から。あとの Stage 1 のブリーフィングで起点を変えない", () => {
    const enteredAt = { s2: instant(S2_ENTERED_MS), s1: instant(S1_STARTED_MS - 1_000) };
    const inS1 = viewWith({ stage: "s1" }, { enteredAt, s1: S1 });
    expect(raceElapsedMs(inS1, S1_STARTED_MS + 10_000)).toBe(
      S1_STARTED_MS + 10_000 - S2_ENTERED_MS,
    );
  });

  it("Stage 2 に入る前は止まっている", () => {
    expect(raceElapsedMs(viewWith({ stage: "prologue" }), START_MS + 999_999)).toBeNull();
  });
});
