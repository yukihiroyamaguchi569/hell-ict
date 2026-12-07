import type { StageCatalogId } from "./schemas.js";

/** 遊ぶステージの並び（遊ぶ順）。シナリオがこのファイルを置き換える。決まりは scenarioStepsSchema。 */
export const scenarioSteps = [
  "prologue",
  "s1",
  "s2",
  "s3",
  "s4",
  "s5",
  "s6",
  "final",
] as const satisfies readonly StageCatalogId[];
