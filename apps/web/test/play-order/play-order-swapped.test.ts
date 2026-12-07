import { describe, expect, it, vi } from "vitest";

import { advanceFromClearedPrologue } from "./play-order-cases.js";

/** A scenario that plays Stage 2 before Stage 1. */
const steps = vi.hoisted(() => ["prologue", "s2", "s1", "s3", "s4", "s5", "s6", "final"] as const);

vi.mock("@hell-ict/content", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scenarioSteps: steps,
}));

describe("入れ替えた並び（Stage 2 → Stage 1）", () => {
  it("着任をクリアしたら advance {prologue→s2} を送る", async () => {
    const { commands, stage } = await advanceFromClearedPrologue();
    expect(commands.filter((command) => command.type === "advance")).toMatchObject([
      { from: "prologue", to: "s2" },
    ]);
    expect(stage).toBe("s2");
  });
});
