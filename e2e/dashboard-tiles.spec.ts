import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/**
 * 会場ディスプレイ用の進捗タイル（apps/worker/dashboard/tiles.html → /tiles.html）。停留所と
 * ゴールの位置は Worker の GET /api/progress/stops から読む。dashboard-rank.spec.ts と同じく、
 * 実サーバを立てず page.route で HTML と API を差し替える。
 */
const tilesHtml = readFileSync(
  new URL("../apps/worker/dashboard/tiles.html", import.meta.url),
  "utf8",
);

const BASE = "http://tiles.test";
const now = new Date().toISOString().replace("T", " ").slice(0, 19);

type Course = { stops: string[]; goalPos: number };

const SHORT_COURSE: Course = { stops: ["Prologue", "S2", "S3", "Final"], goalPos: 3 };

const summary = {
  teams: [
    { publicId: "0a1b2c3d", teamName: "ゴール班", pos: 3, updatedAt: now },
    { publicId: "1a1b2c3d", teamName: "途中班", pos: 1, updatedAt: now },
  ],
  events: [],
};

/** Opens the tiles. `stopsOk()` decides, per request, whether the stops route answers. */
const openTiles = async (page: Page, course: Course, stopsOk: () => boolean): Promise<void> => {
  await page.route(`${BASE}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/tiles.html") {
      await route.fulfill({ contentType: "text/html; charset=utf-8", body: tilesHtml });
      return;
    }
    if (url.pathname === "/api/progress/stops" && stopsOk()) {
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(course) });
      return;
    }
    if (url.pathname === "/api/progress/summary") {
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(summary) });
      return;
    }
    await route.fulfill({ status: 404, body: "Not found" });
  });
  await page.goto(`${BASE}/tiles.html`);
};

test("停留所とゴールの金色は、Workerが返す並びのとおりに描く（短い並び）", async ({ page }) => {
  await openTiles(page, SHORT_COURSE, () => true);

  const tiles = page.locator(".tile");
  await expect(tiles).toHaveCount(2);
  await expect(tiles.first()).toHaveClass(/\bgoal\b/);
  await expect(tiles.nth(1)).not.toHaveClass(/\bgoal\b/);
  await expect(page.locator("#legend .chip")).toHaveText(SHORT_COURSE.stops);
  await expect(page.locator("#legend .chip.goal")).toHaveText("Final");
});

test("停留所が取れないうちは凡例にそう出して接続断を点け、取れたら凡例と盤面を描く", async ({
  page,
}) => {
  await page.clock.install();
  let stopsUp = false;
  await openTiles(page, SHORT_COURSE, () => stopsUp);

  await expect(page.locator("#link")).toHaveClass(/\bdown\b/);
  await expect(page.locator("#legend")).toHaveText("停留所を取得中…");
  await expect(page.locator(".tile")).toHaveCount(0);

  stopsUp = true;
  await page.clock.runFor(10_000);
  await expect(page.locator("#link")).not.toHaveClass(/\bdown\b/);
  await expect(page.locator("#legend .chip")).toHaveText(SHORT_COURSE.stops);
  await expect(page.locator(".tile")).toHaveCount(2);
});
