import { describe, expect, it } from "vitest";

import { GAME_STAGE_IDS, isTrapStage, JUDGED_STAGE_IDS } from "../../src/schemas/game.js";
import { LAST_STAGE_POSITION, nextGameStage } from "../../src/schemas/stage-order.js";

describe("nextGameStage", () => {
  it("steps one stage forward through the whole play order", () => {
    expect(JUDGED_STAGE_IDS.map(nextGameStage)).toEqual([
      "s1",
      "s2",
      "s3",
      "s4",
      "s5",
      "s6",
      "final",
    ]);
  });

  it("leads the first stage to the second", () => {
    expect(nextGameStage("prologue")).toBe("s1");
  });

  it("leads the stage before the last to the last", () => {
    expect(nextGameStage("s6")).toBe("final");
  });
});

describe("isTrapStage", () => {
  it.each(["s3", "s5"] as const)("is true for the trap stage %s", (stage) => {
    expect(isTrapStage(stage)).toBe(true);
  });

  it.each(["prologue", "s1", "s2", "s4", "s6", "final"] as const)(
    "is false for %s, which has no trap",
    (stage) => {
      expect(isTrapStage(stage)).toBe(false);
    },
  );
});

describe("LAST_STAGE_POSITION", () => {
  it("is the position of Final, the last stage", () => {
    expect(LAST_STAGE_POSITION).toBe(7);
    expect(GAME_STAGE_IDS[LAST_STAGE_POSITION]).toBe("final");
  });
});
