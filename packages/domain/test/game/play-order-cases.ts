import { describe, expect, it } from "vitest";

import { applyGameCommand } from "../../src/game/apply-game-command.js";
import {
  initialTeamGameState,
  teamGamePosition,
  teamGameStanding,
} from "../../src/game/team-game.js";
import {
  GAME_STAGE_IDS,
  gameInstantSchema,
  gameStagePosition,
  gameStateSchema,
  JUDGED_STAGE_IDS,
  TRAP_STAGE_IDS,
} from "../../src/schemas/game.js";
import type {
  GameCommand,
  GameStageId,
  GameState,
  JudgedStageId,
  TrapStageId,
} from "../../src/schemas/game.js";
import {
  FIRST_GAME_STAGE,
  isStageInPlay,
  LAST_STAGE_POSITION,
  nextGameStage,
} from "../../src/schemas/stage-order.js";
import { teamGameStateSchema } from "../../src/schemas/team-game.js";
import type { TeamGameState } from "../../src/schemas/team-game.js";
import { nextId } from "./helpers.js";

/*
 * Cases for a play order swapped in by a test file (`play-order-*.test.ts`). Each such file
 * replaces content's `scenarioSteps` with `vi.mock` (as another scenario would replace the file)
 * and runs these against the domain loaded with it: the code has no branch for tests.
 */

const NOW = gameInstantSchema.parse("2026-10-31T01:00:00.000Z");

export const judge = (stage: JudgedStageId, outcome: "pass" | "reject" | "trap"): GameCommand => ({
  type: "record-judgement",
  commandId: nextId(),
  stage,
  judgement: { outcome },
});

export const advance = (from: GameStageId, to: GameStageId): GameCommand => ({
  type: "advance",
  commandId: nextId(),
  from,
  to,
});

export const completePenalty = (stage: TrapStageId): GameCommand => ({
  type: "complete-penalty",
  commandId: nextId(),
  stage,
});

/**
 * Plays `commands` from the start and returns the team's whole state (D1's state plus the entry
 * times its events give), failing loudly on any command that is not applied.
 */
export const playTeam = (commands: readonly GameCommand[]): TeamGameState => {
  let team = initialTeamGameState(NOW);
  for (const command of commands) {
    const result = applyGameCommand(team.game, command, NOW);
    if (result.verdict.status !== "applied") {
      throw new Error(`${command.type} was not applied: ${JSON.stringify(result.verdict)}`);
    }
    const enteredAt = { ...team.enteredAt };
    for (const event of result.events) {
      if (event.type === "stage-entered" && event.stage !== "prologue") {
        enteredAt[event.stage] = event.at;
      }
    }
    team = { ...team, game: result.state, enteredAt };
  }
  return teamGameStateSchema.parse(team);
};

/** The regular route through `steps`, without traps: pass each stage and step to the next. */
export const route = (steps: readonly GameStageId[]): GameCommand[] =>
  steps.flatMap((from, index) => {
    const to = steps[index + 1];
    return from === "final" || to === undefined ? [] : [judge(from, "pass"), advance(from, to)];
  });

export const verdictOf = (state: GameState, command: GameCommand) =>
  applyGameCommand(state, command, NOW).verdict;

const outOfPlay = <T extends GameStageId>(ids: readonly T[]): T[] =>
  ids.filter((id) => !isStageInPlay(id));

/** The cases every play order must pass. `steps` is the order the calling file mocked in. */
export const describePlayOrder = (steps: readonly GameStageId[]): void => {
  describe(`並び ${steps.join(" → ")}`, () => {
    it("位置・最後の位置・次のステージが並びの番号になる", () => {
      expect(steps.map(gameStagePosition)).toEqual(steps.map((_stage, index) => index));
      expect(LAST_STAGE_POSITION).toBe(steps.length - 1);
      expect(FIRST_GAME_STAGE).toBe("prologue");
      const judged = steps.filter((stage): stage is JudgedStageId => stage !== "final");
      expect(judged.map(nextGameStage)).toEqual(steps.slice(1));
    });

    it("並びに無いステージには位置が無い", () => {
      const missing = GAME_STAGE_IDS.filter((id) => !steps.includes(id));
      expect(missing.length).toBeGreaterThan(0);
      for (const stage of missing) {
        expect(isStageInPlay(stage)).toBe(false);
        expect(() => gameStagePosition(stage)).toThrow(`stage ${stage} is not in play`);
      }
      for (const stage of steps) expect(isStageInPlay(stage)).toBe(true);
    });

    it("最初から最後まで advance で進め、順位は並びの番号を 1 つずつ進む", () => {
      const commands = route(steps);
      const positions = commands.map(
        (_command, index) => teamGameStanding(playTeam(commands.slice(0, index + 1))).pos,
      );
      // Each stage: its clear moves the piece one stop, the entry into the next keeps it there.
      expect(positions).toEqual(
        steps.slice(0, -1).flatMap((_stage, index) => [index + 1, index + 1]),
      );
      const finished = playTeam(commands);
      expect(finished.game.stage).toBe("final");
      expect(teamGamePosition(finished)).toBe(steps.length - 1);
      expect(teamGameStanding(finished).finishedAt).not.toBeNull();
      expect(finished.game.penalties).toEqual({ s3: "none", s5: "none" });
    });

    it("順位の到達時刻は、その位置へ動かしたクリアの時刻", () => {
      const second = steps[1] ?? "final";
      const cleared = playTeam([judge("prologue", "pass"), advance("prologue", second)]);
      expect(teamGameStanding(cleared)).toMatchObject({
        stage: second,
        pos: 1,
        reachedAt: cleared.game.clearedAt.prologue,
      });
    });

    it("並びの 2 つ先へは飛ばせない", () => {
      const state = playTeam([judge("prologue", "pass")]).game;
      expect(verdictOf(state, advance("prologue", steps[2] ?? "final"))).toEqual({
        status: "rejected",
        reason: "skip-forbidden",
      });
    });

    it("並びに無いステージへは進めず、判定も記録できず、罰も済ませられない", () => {
      const state = playTeam([judge("prologue", "pass")]).game;
      for (const stage of outOfPlay(JUDGED_STAGE_IDS)) {
        expect(verdictOf(state, advance("prologue", stage))).toEqual({
          status: "rejected",
          reason: "skip-forbidden",
        });
        expect(verdictOf(state, judge(stage, "trap"))).toEqual({
          status: "rejected",
          reason: "stage-mismatch",
        });
      }
      for (const stage of outOfPlay(TRAP_STAGE_IDS)) {
        expect(verdictOf(state, completePenalty(stage))).toEqual({
          status: "rejected",
          reason: "no-penalty-in-progress",
        });
      }
    });

    it("不変条件は、並びに無いステージにいる・クリアした・入った・罰が立った状態を拒む", () => {
      const finished = playTeam(route(steps));
      const at = finished.startedAt;
      expect(gameStateSchema.safeParse(finished.game).success).toBe(true);
      for (const stage of outOfPlay(JUDGED_STAGE_IDS)) {
        const onIt = { ...finished.game, stage };
        expect(gameStateSchema.safeParse(onIt).success, `on ${stage}`).toBe(false);
        expect(teamGameStateSchema.safeParse({ ...finished, game: onIt }).success).toBe(false);
        const clearedIt = {
          ...finished.game,
          clearedAt: { ...finished.game.clearedAt, [stage]: at },
        };
        expect(gameStateSchema.safeParse(clearedIt).success, `cleared ${stage}`).toBe(false);
        const enteredIt = { ...finished, enteredAt: { ...finished.enteredAt, [stage]: at } };
        expect(teamGameStateSchema.safeParse(enteredIt).success, `entered ${stage}`).toBe(false);
      }
      for (const stage of outOfPlay(TRAP_STAGE_IDS)) {
        for (const penalty of ["in-progress", "done"] as const) {
          const fired = {
            ...finished.game,
            penalties: { ...finished.game.penalties, [stage]: penalty },
          };
          expect(gameStateSchema.safeParse(fired).success, `${stage} ${penalty}`).toBe(false);
        }
      }
    });
  });
};
