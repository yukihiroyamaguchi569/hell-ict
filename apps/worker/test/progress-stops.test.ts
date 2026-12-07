import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { progressStopsSchema } from "../src/progress-stops.js";
import { get } from "./support.js";

/** The stops the dashboards draw, under the scenario in this repository (the full order). */
describe("GM の画面が読む停留所（GET /api/progress/stops）", () => {
  it("トークンなしで読め、いまの並びではこれまでの画面と同じ 8 つの名前で、ゴールは 7", async () => {
    const response = await get("/api/progress/stops");
    expect(response.status).toBe(200);
    expect(progressStopsSchema.parse(await response.json())).toEqual({
      stops: ["Prologue", "S1", "S2", "S3", "S4", "S5", "S6", "Final"],
      goalPos: 7,
    });
  });

  it("別オリジンからは入口ガードで 403", async () => {
    const response = await exports.default.fetch(
      new Request("https://example.test/api/progress/stops", {
        headers: { Origin: "https://evil.test" },
      }),
    );
    expect(response.status).toBe(403);
  });
});
