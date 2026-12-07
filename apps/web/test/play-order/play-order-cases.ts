import {
  applyTeamGameCommand,
  gameInstantSchema,
  gameViewResponseSchema,
  initialTeamGameState,
  teamGameCommandSchema,
  teamGamePosition,
} from "@hell-ict/domain";
import type { TeamGameCommand, TeamGameState, TeamGameViewState } from "@hell-ict/domain";
import { FakeClock, FakeIdGenerator } from "@hell-ict/domain/fakes";
import { effectScope, ref } from "vue";

import { createGameApi } from "../../src/api/game-api.js";
import { createGameSession } from "../../src/composables/use-game-session.js";
import { useMailSelection } from "../../src/inbox/use-stage-inbox.js";
import type { HttpRequest, HttpResponse } from "../../src/ports.js";
import { usePrologue } from "../../src/stages/prologue/use-prologue.js";
import {
  FakeHttp,
  FakeKeyValueStorage,
  FakeResumeSignal,
  FakeScheduler,
  flush,
  ok,
  sessionBody,
  START_MS,
  viewBody,
} from "../fakes.js";

/*
 * Helpers for the screen under a play order swapped in by a test file (`play-order-*.test.ts`).
 * Each such file replaces content's `scenarioSteps` with `vi.mock`, as another scenario would
 * replace the file, so the code under test has no branch for tests.
 */

const CODE = "123456";
const IDS = Array.from(
  { length: 8 },
  (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
);

export const instant = (ms: number) => gameInstantSchema.parse(new Date(ms).toISOString());

/** A team that has just started, as the screen sees it. */
export const BASE_VIEW: TeamGameViewState = gameViewResponseSchema.parse(viewBody(0)).state;

/** `BASE_VIEW` with the game and the other fields replaced. */
export const viewWith = (
  game: Partial<TeamGameViewState["game"]>,
  rest: Partial<TeamGameViewState> = {},
): TeamGameViewState => ({ ...BASE_VIEW, ...rest, game: { ...BASE_VIEW.game, ...game } });

/** The Worker's game API over the real domain rules (loaded with the swapped order). */
const serve = (state: { current: TeamGameState }, commands: TeamGameCommand[]) => {
  const view = () => {
    const { game, ...rest } = state.current;
    const { processedCommandIds, ...shown } = game;
    void processedCommandIds;
    const body = { state: { ...rest, game: shown }, pos: teamGamePosition(state.current) };
    return { ...body, serverNow: START_MS, ai: { status: "none" } };
  };
  return (request: HttpRequest): HttpResponse => {
    if (request.path === "/api/session") return ok(sessionBody(CODE, 1));
    if (request.path.endsWith("/game")) return ok(view());
    const command = teamGameCommandSchema.parse(request.body);
    commands.push(command);
    const result = applyTeamGameCommand(state.current, command, {
      ms: START_MS,
      at: instant(START_MS),
    });
    if (result.status === "rejected") {
      return ok({ status: "rejected", reason: result.reason, judgement: null, ...view() });
    }
    state.current = result.state;
    return ok({ status: "applied", events: result.events, judgement: null, ...view() });
  };
};

/**
 * Joins a team whose Prologue is cleared and lets the Prologue's screen send its `advance`.
 * Returns the commands the screen sent and the stage the team is on afterwards.
 */
export const advanceFromClearedPrologue = async () => {
  const initial = initialTeamGameState(instant(START_MS));
  const state = {
    current: {
      ...initial,
      game: { ...initial.game, clearedAt: { prologue: instant(START_MS) } },
      inbox: { openedAt: START_MS, sent: ["p0", "p1", "p2"] },
    } satisfies TeamGameState,
  };
  const commands: TeamGameCommand[] = [];
  const scheduler = new FakeScheduler();
  const session = createGameSession({
    api: createGameApi(new FakeHttp(serve(state, commands))),
    clock: new FakeClock(new Date(START_MS)),
    ids: new FakeIdGenerator(IDS),
    storage: new FakeKeyValueStorage(),
    scheduler,
    resume: new FakeResumeSignal(),
  });
  await session.join(CODE);
  const context = {
    ...{ session, serverNow: ref(START_MS), sessionStorage: new FakeKeyValueStorage() },
    ...{ scheduler, mail: useMailSelection() },
    ...{
      sfx: { play: () => undefined, tone: () => undefined },
      karubeRead: ref(new Set<string>()),
      chatPiiBlocks: ref(0),
      teamName: ref(""),
    },
  };
  const scope = effectScope();
  scope.run(() => usePrologue(context));
  await flush();
  scope.stop();
  return { commands, stage: state.current.game.stage };
};
