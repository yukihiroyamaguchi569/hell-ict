import { describe, expect, it, vi } from "vitest";

import { gameStateSchema } from "../../src/schemas/game.js";
import {
  advance,
  completePenalty,
  describePlayOrder,
  judge,
  playTeam,
  route,
  verdictOf,
} from "./play-order-cases.js";

/** A scenario that plays Stage 3 before Stage 1. */
const steps = vi.hoisted(() => ["prologue", "s3", "s1", "final"] as const);

vi.mock("@hell-ict/content", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scenarioSteps: steps,
}));

describePlayOrder(steps);

describe("入れ替えた並び（Stage 3 のあとに Stage 1）", () => {
  it("Stage 3 の罠と罰を経て Stage 1 へ進み、罰は済みのままゴールまで通る", () => {
    const team = playTeam([
      judge("prologue", "pass"),
      advance("prologue", "s3"),
      judge("s3", "trap"),
      completePenalty("s3"),
      judge("s3", "pass"),
      advance("s3", "s1"),
      judge("s1", "pass"),
      advance("s1", "final"),
    ]);
    expect(team.game.penalties).toEqual({ s3: "done", s5: "none" });
    expect(team.game.stage).toBe("final");
  });

  it("罰の間は Stage 3 をクリアできない", () => {
    const state = playTeam([
      judge("prologue", "pass"),
      advance("prologue", "s3"),
      judge("s3", "trap"),
    ]).game;
    expect(verdictOf(state, judge("s3", "pass"))).toEqual({
      status: "rejected",
      reason: "penalty-in-progress",
    });
  });

  it("Stage 1 から Stage 3 へは戻れない", () => {
    const state = playTeam(route(["prologue", "s3", "s1"])).game;
    expect(verdictOf(state, advance("s1", "s3"))).toEqual({
      status: "rejected",
      reason: "not-forward",
    });
  });

  it("Stage 3 にいて、並びで先の Stage 1 のクリアを持つ状態を拒む", () => {
    const state = playTeam(route(["prologue", "s3"])).game;
    const ahead = { ...state, clearedAt: { ...state.clearedAt, s1: state.clearedAt.prologue } };
    expect(gameStateSchema.safeParse(state).success).toBe(true);
    expect(gameStateSchema.safeParse(ahead).success).toBe(false);
  });

  it("Stage 1 にいて、並びで手前の Stage 3 のクリアが無い状態を拒む", () => {
    const state = playTeam(route(["prologue", "s3", "s1"])).game;
    const clearedAt = Object.fromEntries(
      Object.entries(state.clearedAt).filter(([stage]) => stage !== "s3"),
    );
    expect(gameStateSchema.safeParse(state).success).toBe(true);
    expect(gameStateSchema.safeParse({ ...state, clearedAt }).success).toBe(false);
  });

  it("Stage 1 にいるチームで Stage 3 の罰が動いている状態を拒み、済みなら通す", () => {
    const state = playTeam(route(["prologue", "s3", "s1"])).game;
    const withPenalty = (s3: "in-progress" | "done") => ({
      ...state,
      penalties: { ...state.penalties, s3 },
    });
    expect(gameStateSchema.safeParse(withPenalty("in-progress")).success).toBe(false);
    expect(gameStateSchema.safeParse(withPenalty("done")).success).toBe(true);
  });
});
