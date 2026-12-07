import { scenarioSteps, scenarioStepsSchema } from "@hell-ict/content";
import type { StageCatalogId } from "@hell-ict/content";

/**
 * The stages in play, in play order: the scenario's `scenarioSteps`, checked against its rules
 * (catalog ids only, no repeats, the Prologue first, Final last) when the module loads, so that
 * a scenario with a broken order never starts. Every fact about the order is derived from here;
 * the catalog (`GAME_STAGE_IDS`) only names the stages.
 */
export const PLAY_ORDER = scenarioStepsSchema.parse(scenarioSteps);

/** The stage a team starts on. The rules pin it to the Prologue. */
export const FIRST_GAME_STAGE = PLAY_ORDER[0];

/** The position of the last stage (Final): the largest `pos` on the race band. */
export const LAST_STAGE_POSITION = PLAY_ORDER.length - 1;

export const isStageInPlay = (stage: StageCatalogId): boolean => PLAY_ORDER.includes(stage);

/**
 * The stage's index in play order, which is also the mock's `pos`. A stage out of play has no
 * position: asking for one is a bug in the caller, which must check `isStageInPlay` first (a
 * state that passed `gameStateSchema` is only ever on stages in play).
 */
export const gameStagePosition = (stage: StageCatalogId): number => {
  const position = PLAY_ORDER.indexOf(stage);
  if (position < 0) throw new Error(`stage ${stage} is not in play`);
  return position;
};

/**
 * The stage after `stage`, which must be in play. Only the last stage (Final) has none, and the
 * type keeps it out; the fallback is there only because an index into the list may be undefined
 * to the type checker.
 */
export const nextGameStage = (stage: Exclude<StageCatalogId, "final">): StageCatalogId =>
  PLAY_ORDER[gameStagePosition(stage) + 1] ?? "final";
