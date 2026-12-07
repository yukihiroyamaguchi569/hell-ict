import { describe, expect, it, vi } from "vitest";

import { advance, describePlayOrder, judge, playTeam } from "./play-order-cases.js";

/** A scenario without Stage 1 and the stages after Stage 3. */
const steps = vi.hoisted(() => ["prologue", "s2", "s3", "final"] as const);

vi.mock("@hell-ict/content", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scenarioSteps: steps,
}));

describePlayOrder(steps);

describe("短い並び（Stage 1 を外す）", () => {
  it("着任のあと Stage 2 に入り、Stage 2 の入場時刻だけがつく", () => {
    const team = playTeam([judge("prologue", "pass"), advance("prologue", "s2")]);
    expect(team.game.stage).toBe("s2");
    expect(Object.keys(team.enteredAt)).toEqual(["s2"]);
  });

  it("並びにある罠（Stage 3）は罰を動かす", () => {
    const team = playTeam([
      judge("prologue", "pass"),
      advance("prologue", "s2"),
      judge("s2", "pass"),
      advance("s2", "s3"),
      judge("s3", "trap"),
    ]);
    expect(team.game.penalties).toEqual({ s3: "in-progress", s5: "none" });
  });
});
