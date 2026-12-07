import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { httpErrorSchema } from "@hell-ict/domain";
import type * as Domain from "@hell-ict/domain";
import { FakeAiGateway } from "@hell-ict/domain/fakes";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { handleStageChatMessage } from "../src/stage-chat.js";
import { playTo } from "./game-command-support.js";
import { clock, gameOf } from "./game-support.js";
import { PII_NAME } from "./pii-support.js";
import { TEST_ORIGIN } from "./support.js";

/**
 * The Worker decides "a blocked send is a trap" from the stage's AI plan, not from the stage id.
 * Here Stage 5 loses its mark (`blockedIsTrap`), so a blocked send there must only stop the chat.
 */
vi.mock("@hell-ict/domain", async (importOriginal) => {
  const domain = await importOriginal<typeof Domain>();
  return {
    ...domain,
    stageAiPlan: (stage: Domain.GameStageId): Domain.StageAiPlan | null => {
      const plan = domain.stageAiPlan(stage);
      return plan === null ? null : { thread: plan.thread, live: plan.live };
    },
  };
});

beforeEach(() => {
  clock.reset();
});

describe("止めたら罠の印を外した Stage 5", () => {
  it("止めても罠にならず、罰は始まらない。AIは1回も呼ばない", async () => {
    const teamCode = "680101";
    await playTo(teamCode, "s5");
    const before = await gameOf(teamCode);
    const gateway = new FakeAiGateway([{ kind: "success", response: "応答" }]);
    const ctx = createExecutionContext();
    const response = await handleStageChatMessage(
      new Request(`${TEST_ORIGIN}/api/teams/${teamCode}/game/chat/messages`, {
        method: "POST",
        body: JSON.stringify({
          type: "stage-message",
          commandId: crypto.randomUUID(),
          generation: 0,
          text: `${PII_NAME}さんの件`,
        }),
      }),
      { env, ctx },
      teamCode,
      { aiGateway: gateway, nowMs: clock.now().getTime() },
    );
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(422);
    expect(httpErrorSchema.parse(await response.json()).code).toBe("pii_blocked");
    expect(gateway.requests).toHaveLength(0);
    const after = await gameOf(teamCode);
    expect(after.state).toEqual(before.state);
    expect(after.state.game.penalties.s5).toBe("none");
  });
});
