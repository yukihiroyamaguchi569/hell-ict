import { GAME_STAGE_IDS, gameStagePosition, TRAP_STAGE_IDS } from "../schemas/game.js";
import type { GameStageId, JudgedStageId, TrapStageId } from "../schemas/game.js";

/**
 * Facts derived from the play order (`GAME_STAGE_IDS`) and the trap list (`TRAP_STAGE_IDS`), so
 * that no other file writes the order out by hand.
 */

/** The position of the last stage (Final): the largest `pos` on the race band. */
export const LAST_STAGE_POSITION = GAME_STAGE_IDS.length - 1;

/**
 * The stage after `stage`. Only the last stage has none, and the type keeps it out; the fallback
 * is there only because an index into the tuple may be undefined to the type checker.
 */
export const nextGameStage = (stage: JudgedStageId): GameStageId =>
  GAME_STAGE_IDS[gameStagePosition(stage) + 1] ?? "final";

export const isTrapStage = (stage: GameStageId): stage is TrapStageId =>
  TRAP_STAGE_IDS.some((trapStage) => trapStage === stage);
