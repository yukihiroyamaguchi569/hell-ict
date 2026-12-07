# ミニゲームのモジュール化と UI の統一（設計メモ）

2026-12-08 にユーザーが決めた方向の設計メモ。実装の PR はこのメモに沿って出し、決まりが変わったらこのメモを先に直す。

## 1. 決まったこと

- ゲームを「ミニゲーム（遊び方の部品）」と「シナリオ（ミニゲームを並べたリスト）」に分ける。シナリオのリストを書き換えるだけで、ミニゲームを外す・入れ替える・並べ替える・同じものを別の教材で 2 回使う、ができる
- どのミニゲームも、同じ 5 つの流れ（依頼が届く → 作業する → 提出する → 判定を見る → 罠と罰）を同じ部品で見せる
- 「依頼が届く」は全画面で見せる
- 共通の作業枠の見た目は、あとから変えてよい。先に固定するのは「枠とミニゲームの受け渡しの形」だけ（5 章）
- 一気に作り直さない。どの PR のあとでも、いまのシナリオ（8 ステージ）が前と同じに動く
- 保存済みのチームの状態（過去の開催の Durable Object の中身）は新しい形へ移さない。読めなくなってよい
- 全画面の依頼の場面はノベルゲーム風にする。左のペインは「依頼の一覧」と呼ぶ。提出バーに差し戻しのまとめの一行は出さない（画像の案を見て決めた）
- UI は Singularity Society の「UI設計の基礎」（<https://singularitysociety.github.io/societys_statement/development/ui_design/README.html>）に沿う。このリポジトリに当てた決まりは `docs/ui-rules.md`

## 2. 言葉

| 言葉 | 意味 |
|---|---|
| ミニゲーム | 遊び方そのもの。ルール・画面・教材の型の 3 点を 1 つのフォルダに持つ |
| ステップ | シナリオの 1 行。「どのミニゲームを、どの教材・判定の語・制限時間で遊ぶか」 |
| シナリオ | ステップのリストと、全体の設定（伏せ字にする個人情報、使う飾り、文言） |
| エンジン | ミニゲームの名前を知らない共通の側。レースの進行、順位、AI チャット、個人情報の伏せ字、クリア演出、お助けキャラの電話 |

いまの 8 ステージは、次のミニゲームになる（id は案）。

| いま | ミニゲーム | id |
|---|---|---|
| Prologue | 受信箱（メールに返信） | `inbox` |
| Stage 1 | 返信ラッシュ（時間制限つきのラウンド） | `reply-rush` |
| Stage 2 | 表の整形 | `table-cleanup` |
| Stage 3 | 根拠の照合（嘘の罠） | `source-check` |
| Stage 4 | 要約して指示を出す | `summarize-instruct` |
| Stage 5 | 情報の持ち出し（個人情報の罠） | `info-leak` |
| Stage 6 | 画像づくり | `image-make` |
| Final | ゴールとひとこと | `goal` |

## 3. シナリオの形

2 回に分けて変える。段階 1 は「いまの 8 つから選んで並べる」まで。同じミニゲームを別の教材で 2 回使えるのは段階 2 から。

### 3.1 段階 1 の形（確定）

```ts
// packages/content/src/schemas.ts: every stage the engine knows. The single source;
// packages/domain re-exports it as GAME_STAGE_IDS.
export const STAGE_CATALOG = ["prologue", "s1", "s2", "s3", "s4", "s5", "s6", "final"] as const;

// packages/content/src/steps.ts (new; a scenario replaces it): the stages in play, in play order.
export const scenarioSteps = [
  "prologue", "s1", "s2", "s3", "s4", "s5", "s6", "final",
] as const satisfies readonly StageCatalogId[];
```

- 並びの決まり（`scenarioStepsSchema` が実行時に確かめ、合わなければ起動もデプロイも止まる）
  - カタログにある id だけ。同じ id は 1 回まで
  - 最初は `prologue`（着任。チームの開始がここにある）、最後は `final`（ゴール。入った時刻がゴールの時刻）
- 順位（`pos`）は「`scenarioSteps` の何番目か」。最後の位置、次のステージ、状態の不変条件（うしろは全部クリア済み、など）は、すべてこの並びから導く。並びに無いステージにいる状態は schema が拒む
- ステージ id を型として使う所（`GameStageId`）はカタログのままにし、状態の形・API・保存の形は変えない。並びに無いステージの欄は初期値のまま残るだけ
- 順番に結びついた飾りは、当たるステージが並びにあるときだけ出す（引き継ぎメモ、入場の赤い帯、共有フォルダの中身）。キーは今のままステージ id
- レースの時計は「着任の次のステージが始まった時刻」から数える（いまは Stage 1 の開始に決め打ち）。いまのシナリオでは同じ時刻になる
- 伏せ字と送信前の検査が探す個人情報の一覧は、Stage 5 の教材から直接作るのをやめ、content の `protectedData`（シナリオ全体の設定）から読む。いまのシナリオは Stage 5 の教材から `protectedData` を組み立てるので、検知する語は変わらない
- 「AI への送信を止めたら罠」は、ステージ id（`s5`）の決め打ちをやめ、ステージの AI の設定（`STAGE_AI`）の印で決める
- 表彰の集計（`apps/worker/aggregation/*.sql`、`debrief.ts`）は、いまのシナリオ専用のまま残す。ほかのシナリオでは「このシナリオには集計が無い」と返す
- overlay の決まり（public 側の `packages/content/src/*.ts` を 1 つ残らず置き換える）は変えない。`steps.ts` が増えるので、本物のシナリオにも同じファイルを足す

確かめ方: 並びを短くした・入れ替えたシナリオを、テストの中で content の `steps.ts` を差し替えて作り（vitest のモジュールの差し替え。content は overlay で入れ替わる境界なので、本番コードに分岐は足さない）、状態遷移・順位・不変条件・Worker の進捗が通ることを確かめる。

### 3.2 段階 2 の形（案。段階 2b の最初の PR で確定する）

```ts
// packages/content/src/steps.ts
export const scenarioSteps = [
  { id: "arrival", game: "inbox", config: arrivalConfig },
  { id: "ledger", game: "table-cleanup", config: ledgerConfig },
  { id: "rules", game: "source-check", config: rulesConfig },
  { id: "goal", game: "goal", config: goalConfig },
] as const satisfies readonly ScenarioStep[];
```

- ステップの `config` は、そのミニゲームの `configSchema` で実行時に検証する。型は schema から推論する
- 状態・順位・記録のキーは、ステージ id からステップの id に替わる（4 章）。ここで保存の形が変わる
- content のファイルは、ステージごと（`stage3.ts`）からステップごとに替わる。overlay の決まりは「`scenarioSteps` が検証を通ること」に替える

## 4. ミニゲームの形（段階 2a で確定する形）

いまのルール側は 2 層になっている。下の層（`game/apply-game-command.ts`）は、判定の結果（合格・差し戻し・罠）を受けて進行だけを決める共通の状態機械で、ステージの中身を知らない。上の層（`game/team-game.ts`）が、ステージごとの操作を 1 つずつ手で書いている。ミニゲームの形は、この上の層の 1 ステージ分を切り出したもの。

```ts
// packages/domain/src/minigames/minigame.ts
export interface Minigame<State, Command extends { type: string }> {
  readonly kind: MinigameKind; // "inbox" | "reply-rush" | "table-cleanup" | ...
  /** A trap game: the engine keeps a penalty for the step and pins the team while it runs. */
  readonly hasTrap: boolean;
  readonly stateSchema: z.ZodType<State>;
  readonly commandSchema: z.ZodType<Command>;
  /** The step's state when the team is created (e.g. `null` until the step is started). */
  initialState(): State;
  /** Pure. Reads the step's own state and the clock; never the engine's or another step's. */
  handle(step: StepView<State>, command: Command): StepOutcome<State>;
  /** How the AI pane behaves in this step (live or scripted, system prompt, "blocked = trap"). */
  readonly ai: StepAiPlan;
  /** What of a command goes to the activity log (ids and lengths, masked text). */
  logEntry(command: Command): StepLogEntry | null;
}

/** What a mini-game may read. */
export interface StepView<State> {
  readonly state: State;
  readonly now: TeamGameNow;
  readonly enteredAt: GameInstant | null;
  readonly penalty: PenaltyStatus; // "none" unless hasTrap
}

/** What a mini-game may ask the engine to do. The engine decides whether it counts. */
export type StepOutcome<State> =
  // Nothing changes. The command may be sent again.
  | { type: "rejected"; reason: string; detail?: unknown }
  // The step's own state moves (a start, a reply, a generated candidate). No judgement.
  | { type: "kept"; state: State; detail?: unknown }
  // A judge ran. The engine records it (it may refuse: a stale tab, a running penalty).
  // `recorded` runs only if the engine recorded it, with the events it produced
  // (Stage 3 counts recorded traps, Stage 4 counts recorded rejects).
  | {
      type: "judged";
      judgement: "pass" | "reject" | "trap";
      state?: State;
      detail?: unknown;
      recorded?: (state: State, events: readonly GameEvent[]) => State;
    }
  // The penalty's task is done. The engine ends the penalty if one is running.
  | { type: "penalty-done"; state?: State; detail?: unknown };
```

- エンジンの仕事: いまのステップのミニゲームに操作を渡す前に、共通の検査（そのステップにいるか、もうクリア済みでないか）をする。返ってきた `StepOutcome` を、下の層の `record-judgement`・`complete-penalty` に変える。`advance` はエンジンの操作のまま
- ミニゲームは、自分の状態と時計だけを読む。ほかのステップの状態、進行の状態、content の別のステージの教材を読まない。ミニゲームどうしは import しない。共有したいもの（伏せ字、締切の猶予）はエンジンか共通の部品に置く
- 段階 2a（包むだけ）: 上の形を決め、いまの 8 ステージの操作を `handle` に移す。状態の欄（`state.s3` など）、操作の名前（`s3.submit` など）、API、保存の形は変えない。ミニゲームの登録の表は、カタログのステージ id からミニゲームを引く
- 段階 2b（1 つずつ中を整理）: 判定の値と制限時間を `config` へ、状態を `steps[stepId]` へ、操作の名前をミニゲームの名前（`source-check.submit`）へ移し、操作に `stepId` を足す（同じミニゲームを 2 回使うとき、古いタブの操作が次の回に当たらないようにする）。エンジンの状態は次の形になる

```ts
// packages/domain: the engine's state after phase 2b. No stage names.
{
  scenarioId: string,
  stepId: StepId, // where the team is
  startedAt: GameInstant,
  enteredAt: Record<StepId, GameInstant>,
  clearedAt: Record<StepId, GameInstant>,
  penalties: Record<StepId, PenaltyStatus>, // trap steps only
  steps: Record<StepId, unknown>, // each validated by its mini-game's stateSchema
  processedCommandIds: string[],
}
```

- 画面側は、いまの `apps/web/src/stages/stage-module.ts`（`StageModule`・`StageInstance`）を差し込み口として使い続ける。登録の表は、段階 2b でミニゲームの名前から引く形に替える
- サーバ側の記録（`game-activity.ts` の `STAGE_OF_COMMAND`・`SUBMISSION_READERS`）は、ミニゲームの `logEntry` から作る。ステージ名を並べた表を持たない

## 5. UI の統一

### 5 つの流れと部品

| 流れ | 部品 | 決まり |
|---|---|---|
| ① 依頼が届く | 全画面の依頼の場面 | ノベルゲーム風。差出人の絵を大きく置き、下の台詞の箱に名前・役職、台詞を 1 画面ずつ、何画面目か、主ボタン 1 つ（途中は「続きを聞く」、最後は「依頼を受ける」） |
| ② 作業する | 共通の作業枠 | 上に依頼の要点が残る（覚えさせない）。その下がミニゲームの入力 |
| ③ 提出する | 共通の提出バー | 主ボタン 1 つ、常に右下、動詞のラベル。判定中は押せず「判定中…」と出す。差し戻しの件数などのまとめの一行は出さない（直し方は欄のそばにある） |
| ④ 判定を見る | 判定の箱 | 差し戻しは問題の欄のそばに、直し方つきで。入力は消さない。印と言葉を付け、色だけで区別しない |
| ⑤ 罠と罰 | 罠の場面と罰の枠 | 暗転 → 全画面の叱責（①と同じ型の暗い版） → 罰の枠（何をすれば終わるか、進み具合） |

左のペインの見出しは「依頼の一覧」とし、各行に「済み」「いま作業中」「まだ開いていない」を言葉で付ける。

色・文字・余白は `apps/web/src/shell/tokens.css` に集め、部品とミニゲームは色の値を直接書かない。橙（`--warn`）は明るい地の上の文字に使うとコントラスト比が 4.5 対 1 に届かないので、枠と札の地にだけ使い、文字は濃い色にする。

### 作業枠をあとから変えられるようにする決まり

見た目（配置・色・余白・枠の形）は部品 1 つとトークンの中にあるので、あとから変えても直すのは 1 か所で済む。先に固定するのは、枠とミニゲームの受け渡しの形だけ。

1. ミニゲームが枠に渡すのは 3 つ: 依頼の要点（差出人・やること・締切）、入力の中身（そのミニゲームだけの部品）、提出の状態（押せるか、判定中か、ラベル）
2. 提出ボタンと判定の箱は枠が描く。ミニゲームは自分で描かない
3. ミニゲームは自分の入力の中身だけに CSS を書く。枠の幅や高さを決め打ちしない（表のように広い入力は、枠の中で自分がスクロールする）
4. ミニゲームは、枠が 3 ペインの中央にあることを前提にしない

この 4 つを守っていれば、作業枠を 2 段にする、要点を横に出す、提出バーを固定するなどの変更は、ミニゲームを触らずにできる。

### ゲームの理不尽と UI の原則

物語の理不尽（無理な締切、嘘をつく AI、罠）は、教材と文言と制限時間で作る。操作の分かりにくさでは作らない。記事の原則のうち、ゲームのために意図して外すものは次の 2 つだけ。

- 罠の提出の前に確認や警告を出さない（気づくことが学習の目標）
- 提出の取り消し（元に戻す）は無い（罰を時間で払う設計）

## 6. 段階

| 段階 | 中身 | PR の目安 |
|---|---|---|
| 1. 並びをシナリオへ | 3.1 の形。順番、順位の数え方、進捗・GM の画面、個人情報の一覧、罠の印 | 6 本 |
| 2a. ミニゲームの形へ（包むだけ） | 4 章の形を決め、いまの 8 ステージの操作を載せる | 4〜5 本 |
| 2b. ミニゲームの中の整理 | 判定の値・状態・操作の名前を 1 つずつミニゲームへ移す。3.2 の形 | 8〜9 本 |
| 3. UI の統一 | 5 章の部品を作り、ミニゲームを 1 つずつ置き換える。各 PR に前後の画像を付ける | 6〜8 本 |

段階 1 の PR（上から順に。1-3 と 1-4 は 1-2 のあとなら並行できる）

| PR | 中身 |
|---|---|
| 1-1 | 並び・罠の有無・最後の位置を 1 か所から導く（#55。済み） |
| 1-2 | content に `STAGE_CATALOG` と `steps.ts` を置き、domain の並びをそこから読む。短い並び・入れ替えた並びのテスト |
| 1-3 | Worker: 進捗の `pos` と画面の対応、順位、GM の画面（停留所の一覧を API から読む）を並びから導く。集計は今のシナリオ専用と明示する |
| 1-4 | Web: 枠の決め打ちを並びから導く（レースの時計、右ペイン、ミッションバー、共有フォルダ、引き継ぎメモ、赤い帯） |
| 1-5 | 個人情報の一覧を `protectedData` へ。「止めたら罠」をステージの AI の設定の印へ |
| 1-6 | デプロイ: 2 本目のシナリオの置き場と、Worker の名前・D1・R2 を選べるようにする |

- 2 本目のシナリオの置き場は決まった（2026-12-08）。hell-ict-scenario の`scenarios/<名前>/`（体験版は`scenarios/hell-company/`）に直下と同じ形で置き、地獄のICT はリポジトリの直下のまま動かさない。overlay は`--subdir`でフォルダを選ぶ（`docs/development-harness.md`「シナリオの overlay」）
- ふるまいを変えない PR（段階 1・2）と、見た目を変える PR（段階 3）は分ける
- 段階 1・2 の PR は、状態遷移と判定を触るので `監査レーン` のラベルを付ける
- 各 PR で、いまのシナリオの通しの E2E（`e2e/journey/vue-full-run.spec.ts`）が通ることを確かめる
- content の形を変える PR（1-2、1-5、2b）は、本物のシナリオ（hell-ict-scenario）の PR と対にし、`scripts/scenario-check.sh` で両方を重ねて確かめてからマージする

## 7. まだ決まっていないこと

- お助けキャラの電話、発熱者の数の表示を、シナリオの「飾り」としてどこまで一般の形にするか（段階 1 では、文言と数字を content で替えられるところまで。仕組みは今のまま）
- 表彰の集計を、どのシナリオでも使える形にするか、シナリオごとに持つか（段階 1 では今のシナリオ専用のまま）
