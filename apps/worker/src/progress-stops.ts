import { LAST_STAGE_POSITION, PLAY_ORDER } from "@hell-ict/domain";
import type { GameStageId } from "@hell-ict/domain";
import { z } from "zod";

import { json } from "./http.js";

/**
 * The race course the dashboards (dashboard/index.html, tiles.html) draw: the name of each stop
 * in play order, and the goal's position. A team's `pos` in the progress summary is an index
 * into `stops`.
 *
 * `GET /api/progress/stops` is read without a token, like the summary it goes with: the boards
 * on the venue's screen have no GM token. It returns the names only, never what a stage holds.
 */

/** The name of each stage's stop on the boards. Keyed by the catalog, so every stage has one. */
const STOP_LABEL_OF_STAGE = {
  prologue: "Prologue",
  s1: "S1",
  s2: "S2",
  s3: "S3",
  s4: "S4",
  s5: "S5",
  s6: "S6",
  final: "Final",
} as const satisfies Record<GameStageId, string>;

export const progressStopsSchema = z
  .object({ stops: z.array(z.string()).min(1), goalPos: z.number().int().min(0) })
  .strict();

export type ProgressStops = z.infer<typeof progressStopsSchema>;

export const progressStops = (): ProgressStops => ({
  stops: PLAY_ORDER.map((stage) => STOP_LABEL_OF_STAGE[stage]),
  goalPos: LAST_STAGE_POSITION,
});

export const handleProgressStops = (): Response => json(progressStops());
