import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/**
 * 会場ディスプレイ用ダッシュボード（apps/worker/dashboard/index.html）のGMモード。
 *
 * 実サーバを立てず、page.routeでHTMLとAPIを差し替えて動かす。ダッシュボードは
 * `pnpm build:testplay`でpublic/へコピーされる生成物なので、E2Eの起動サーバから
 * 配信されるとは限らない——ここで見たいのは画面の分岐であって配信経路ではない。
 */
const dashboardHtml = readFileSync(
  new URL("../apps/worker/dashboard/index.html", import.meta.url),
  "utf8",
);

const BASE = "http://dashboard.test";
const PUBLIC_ID = "0a1b2c3d";

/** The course GET /api/progress/stops returns under the full play order. */
const COURSE = { stops: ["Prologue", "S1", "S2", "S3", "S4", "S5", "S6", "Final"], goalPos: 7 };

const summary = {
  teams: [
    {
      publicId: PUBLIC_ID,
      teamName: "感染対策室",
      pos: 3,
      updatedAt: new Date().toISOString().replace("T", " ").slice(0, 19),
    },
  ],
  events: [],
};

/** リセットAPIの応答を差し替えられるようにしつつ、呼ばれた回数も数える。 */
type ResetStub = { status: number; calls: string[]; delayMs?: number };

const openDashboard = async (page: Page, hash: string, reset: ResetStub): Promise<void> => {
  await page.route(`${BASE}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/dashboard.html") {
      await route.fulfill({ contentType: "text/html; charset=utf-8", body: dashboardHtml });
      return;
    }
    if (url.pathname === "/api/progress/stops") {
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(COURSE) });
      return;
    }
    if (url.pathname === "/api/progress/summary") {
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(summary) });
      return;
    }
    if (url.pathname.startsWith("/api/gm/")) {
      reset.calls.push(route.request().headers()["authorization"] ?? "");
      if (reset.delayMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, reset.delayMs));
      }
      await route.fulfill({
        status: reset.status,
        contentType: "application/json",
        body: reset.status === 200 ? '{"ok":true}' : '"Not found"',
      });
      return;
    }
    await route.fulfill({ status: 404, body: "Not found" });
  });
  await page.goto(`${BASE}/dashboard.html${hash}`);
  await expect(page.getByText("感染対策室")).toBeVisible();
};

test("ハッシュなしではトークン欄もリセットボタンも出ない", async ({ page }) => {
  await openDashboard(page, "", { status: 200, calls: [] });
  await expect(page.getByLabel("GMトークン")).toBeHidden();
  await expect(page.getByRole("button", { name: "リセット" })).toHaveCount(0);
});

test("#gmでトークン欄とリセットボタンが出て、確認を取り消すと何も呼ばない", async ({ page }) => {
  const reset: ResetStub = { status: 200, calls: [] };
  await openDashboard(page, "#gm", reset);
  await expect(page.getByLabel("GMトークン")).toBeVisible();

  page.once("dialog", (dialog) => {
    expect(dialog.message()).toContain("感染対策室");
    void dialog.dismiss();
  });
  await page.getByRole("button", { name: "リセット" }).click();
  await expect(page.getByText("リセットしました")).toHaveCount(0);
  expect(reset.calls).toEqual([]);
});

test("保存したトークンをBearerで送り、結果を行に表示する", async ({ page }) => {
  const reset: ResetStub = { status: 200, calls: [] };
  await openDashboard(page, "#gm", reset);
  await page.getByLabel("GMトークン").fill("secret-token");
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.getByText("保存しました")).toBeVisible();

  page.once("dialog", (dialog) => {
    void dialog.accept();
  });
  await page.getByRole("button", { name: "リセット" }).click();
  await expect(page.getByText("リセットしました")).toBeVisible();
  expect(reset.calls).toEqual(["Bearer secret-token"]);
});

test("404はトークンの確認を促す", async ({ page }) => {
  const reset: ResetStub = { status: 404, calls: [] };
  await openDashboard(page, "#gm", reset);
  page.once("dialog", (dialog) => {
    void dialog.accept();
  });
  await page.getByRole("button", { name: "リセット" }).click();
  await expect(page.getByText("トークンを確認してください")).toBeVisible();
});

test("実行中は再描画を挟んでもボタンがdisabledのまま（二重実行しない）", async ({ page }) => {
  // 2026-09-06にポーリングを3秒→10秒へ広げた（D1のrows read対策）。リセットの
  // タイムアウト（8秒）より間隔が長くなったので、実行中に定期ポーリングの再描画が
  // 挟まることはもう無い。それでも再描画そのもの（render）が実行中のdisabledを
  // 復元することは守る必要があるため、同じrenderを通るhashchangeで確かめる。
  const reset: ResetStub = { status: 200, calls: [], delayMs: 6000 };
  await openDashboard(page, "#gm", reset);
  const button = page.getByRole("button", { name: "リセット" });

  page.once("dialog", (dialog) => {
    void dialog.accept();
  });
  await button.click();
  await expect(button).toBeDisabled();

  // 再描画を挟んでも押せる状態に戻らない。戻ると同じチームを二重にリセットできる。
  await page.evaluate(() => {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await expect(button).toBeDisabled();
  await expect(page.getByText("実行中…")).toBeVisible();

  // 完了すれば解除され、以後はまた押せる。結果の文言は次の再描画で戻る
  // ——再描画で行を作り直した後は、飛行中の要求が持つノードが画面から外れており、
  // 結果はresetNotesから描き直される（次のポーリングは最長10秒後）。
  await expect(page.getByText("リセットしました")).toBeVisible({ timeout: 15_000 });
  await expect(button).toBeEnabled();
  expect(reset.calls).toHaveLength(1);
});
