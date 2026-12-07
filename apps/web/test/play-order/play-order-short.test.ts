import { stageEntryBands } from "@hell-ict/content";
import type { GameEvent } from "@hell-ict/domain";
import { describe, expect, it, vi } from "vitest";
import { effectScope } from "vue";

import { BAND_HOLD_MS, bandStageOf, useRedBand } from "../../src/composables/use-red-band.js";
import { raceElapsedMs, shellFacts, shellView } from "../../src/shell/shell-view.js";
import { sharedFolderItems } from "../../src/viewer/shared-folder-view.js";
import { FakeScheduler, START_MS } from "../fakes.js";
import { advanceFromClearedPrologue, instant, viewWith } from "./play-order-cases.js";

/** A scenario without Stage 1 and the stages after Stage 3. */
const steps = vi.hoisted(() => ["prologue", "s2", "s3", "final"] as const);

vi.mock("@hell-ict/content", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scenarioSteps: steps,
}));

const S2_ENTERED_MS = START_MS + 60_000;
const inS2 = viewWith({ stage: "s2" }, { enteredAt: { s2: instant(S2_ENTERED_MS) } });

describe("短い並び（Stage 1 を外す）: 着任のあと", () => {
  it("着任をクリアしたら advance {prologue→s2} を1回送り、Stage 2 に入る", async () => {
    const { commands, stage } = await advanceFromClearedPrologue();
    expect(commands.filter((command) => command.type === "advance")).toMatchObject([
      { from: "prologue", to: "s2" },
    ]);
    expect(stage).toBe("s2");
  });
});

describe("短い並び: レースの時計は Stage 2 に入った時刻から", () => {
  it("着任のあいだは止まっている", () => {
    expect(raceElapsedMs(viewWith({ stage: "prologue" }), START_MS + 999_999)).toBeNull();
  });

  it("Stage 2 に入った時刻から進む（Stage 1 の状態は見ない）", () => {
    expect(raceElapsedMs(inS2, S2_ENTERED_MS)).toBe(0);
    expect(raceElapsedMs(inS2, S2_ENTERED_MS + 61_500)).toBe(61_500);
  });

  it("先のステージでも Final でも同じ起点で進み続ける", () => {
    const enteredAt = {
      s2: instant(S2_ENTERED_MS),
      s3: instant(S2_ENTERED_MS + 60_000),
      final: instant(S2_ENTERED_MS + 120_000),
    };
    expect(raceElapsedMs(viewWith({ stage: "s3" }, { enteredAt }), S2_ENTERED_MS + 90_000)).toBe(
      90_000,
    );
    expect(
      raceElapsedMs(viewWith({ stage: "final" }, { enteredAt }), S2_ENTERED_MS + 200_000),
    ).toBe(200_000);
  });
});

describe("短い並び: 共有フォルダ", () => {
  const ids = (stage: Parameters<typeof sharedFolderItems>[0]) =>
    sharedFolderItems(stage).map((item) => item.id);

  it("並びに無い Stage 1 の引き継ぎメモは、着任にも Stage 2 にも置かない", () => {
    expect(ids("prologue")).toEqual([]);
    expect(ids("s2")).toEqual([]);
  });

  it("並びにある Stage 3 の資料は今までどおり", () => {
    expect(ids("s3")).toEqual(["s3contaminated", "s3manual"]);
    expect(ids("final")).toEqual([]);
  });

  it("並びに無いステージを渡されても何も置かない", () => {
    expect(ids("s1")).toEqual([]);
  });
});

describe("短い並び: 赤い帯", () => {
  it("着任から Stage 2 に入ったら Stage 2 の帯を出す", () => {
    const scheduler = new FakeScheduler();
    let listener: (events: readonly GameEvent[]) => void = () => undefined;
    const scope = effectScope();
    const band = scope.run(() =>
      useRedBand({
        scheduler,
        subscribe: (heard) => {
          listener = heard;
          return () => undefined;
        },
        onShow: () => undefined,
      }),
    );
    listener([
      { type: "stage-cleared", stage: "prologue", at: instant(START_MS) },
      { type: "stage-entered", stage: "s2", at: instant(START_MS) },
    ]);
    expect(band?.phase.value).toBe("in");
    expect(band?.text.value).toBe(stageEntryBands.s2);
    scheduler.advanceBy(BAND_HOLD_MS.s2);
    expect(band?.phase.value).toBe("out");
    scope.stop();
  });
});

describe("短い並び: 赤い帯は並びに無いステージでは出さない", () => {
  it("帯を持つ Stage 4 でも、並びに無ければ入場の出来事で帯を選ばない", () => {
    const entered = (stage: "s3" | "s4"): GameEvent => ({
      type: "stage-entered",
      stage,
      at: instant(START_MS),
    });
    expect(bandStageOf([entered("s4")])).toBeNull();
    expect(bandStageOf([entered("s3"), entered("s4")])).toBe("s3");
  });
});

describe("短い並び: 右ペイン", () => {
  it("Stage 2 は着任の直後でも、クリアまで AI を畳んでおく", () => {
    expect(shellView(shellFacts(inS2, null)).right).toBe("collapsed");
    const cleared = viewWith(
      { stage: "s2", clearedAt: { prologue: instant(START_MS), s2: instant(S2_ENTERED_MS) } },
      { enteredAt: { s2: instant(S2_ENTERED_MS) } },
    );
    expect(shellView(shellFacts(cleared, null)).right).toBe("shown");
  });

  it("Stage 3 と Final はいつもどおり", () => {
    expect(shellView(shellFacts(viewWith({ stage: "s3" }), null)).right).toBe("shown");
    expect(shellView(shellFacts(viewWith({ stage: "final" }), null)).right).toBe("hidden");
  });
});
