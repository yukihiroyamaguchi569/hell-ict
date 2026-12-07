import { describe, expect, it, vi } from "vitest";

/** A scenario whose order breaks the rules (it does not start with the Prologue). */
vi.mock("@hell-ict/content", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scenarioSteps: ["s1", "final"],
}));

describe("並びの決まりを破るシナリオ", () => {
  it("domain の並びを読み込めない（起動しない）", async () => {
    await expect(import("../../src/schemas/stage-order.js")).rejects.toThrow();
  });
});
