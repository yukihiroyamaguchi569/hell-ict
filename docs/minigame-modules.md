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

## 3. シナリオの形（案。段階 1 の PR で確定する）

```ts
// packages/content: one scenario = one ordered list of steps.
export const scenario = {
  id: "dummy",
  steps: [
    { id: "arrival", game: "inbox", config: arrivalConfig },
    { id: "ledger", game: "table-cleanup", config: ledgerConfig },
    { id: "rules", game: "source-check", config: rulesConfig },
    { id: "goal", game: "goal", config: goalConfig },
  ],
  // Names, phone numbers etc. that the pre-send gate and the masking look for.
  // Today these are built from Stage 5's material; they move to the scenario.
  protectedData: protectedData,
  // Optional decorations of the shell (fever meter, handover notes, red band).
  decorations: {},
} satisfies Scenario;
```

- 順位（`pos`）は「リストの何番目か」。進捗の画面、順位、集計の SQL、GM の画面は、リストの長さとステップの名前をシナリオから読む
- ステップの `config` は、そのミニゲームの `configSchema` で実行時に検証する。型は schema から推論する
- シナリオの overlay（`scripts/lib/scenario-overlay.sh`）は、いまは `packages/content/src/*.ts` を 1 つ残らず置き換える決まり。ステップごとのファイルを置けるよう、決まりを「`scenario.ts` が export する `scenario` が検証を通ること」に替える

## 4. ミニゲームの形（案。段階 2 の最初の PR で確定する）

```ts
// packages/domain: what every mini-game gives the engine. Pure functions only.
export interface Minigame<Config, State, Command> {
  readonly id: MinigameId;
  readonly configSchema: z.ZodType<Config>;
  readonly stateSchema: z.ZodType<State>;
  readonly commandSchema: z.ZodType<Command>;
  /** A trap stage: the engine keeps a penalty for the step and pins the team while it runs. */
  readonly hasTrap: boolean;
  start(config: Config, now: GameInstant): State;
  apply(state: State, command: Command, context: StepContext<Config>): StepResult<State>;
  /** How the AI pane behaves in this step (live or scripted, which system prompt, the gate). */
  ai(config: Config, state: State): StepAiPlan;
  /** The next instant at which the engine must wake the step (a deadline), if any. */
  settleAt?(config: Config, state: State): GameInstant | null;
}

// The engine only reads the outcome.
export type StepResult<State> =
  | { status: "applied"; state: State; judgement?: "pass" | "reject" | "trap"; events: readonly StepEvent[] }
  | { status: "rejected"; reason: string };
```

エンジンの状態は、ステージごとの決まった欄をやめ、ステップの id で引く。

```ts
// packages/domain: the engine's state. No stage names.
{
  scenarioId: string,
  stepIndex: number,
  enteredAt: Record<StepId, GameInstant>,
  clearedAt: Record<StepId, GameInstant>,
  penalties: Record<StepId, "none" | "in-progress" | "done">, // trap steps only
  steps: Record<StepId, unknown>, // each validated by its mini-game's stateSchema
  processedCommandIds: string[],
}
```

- 操作は `{ type: "step", stepId, command }` の 1 種類に包み、中身はミニゲームの `commandSchema` で検証する。`advance` と罰の完了はエンジンの操作のまま
- 画面側は、いまの `apps/web/src/stages/stage-module.ts`（`StageModule`・`StageInstance`）を差し込み口として使い続ける。登録の表は「ステージの id」から「ミニゲームの id」で引く形に替える
- サーバ側の記録（`game-activity.ts` の対応表、`activity-log.ts` のイベント名）は、ミニゲームが返す `events` から作る。ステージ名を並べた表を持たない
- 個人情報の罠（AI への送信を止めて罠にする）は、`ai()` の返す計画に「止めたら罠」を書けるようにし、`"s5"` の決め打ちをやめる
- ミニゲームどうしは import しない。共有したいものはエンジンか共通の部品に置く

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
| 1. 並びをシナリオへ | 順番、罠の有無、順位の数え方、進捗・集計・GM の画面を、固定の 8 つからシナリオのリストに替える。個人情報の一覧をシナリオの設定へ移す | 4〜5 本 |
| 2. ミニゲームの形へ | 4 章の形を決め、いまの 8 つを包むだけで載せる（2a）。そのあと 1 つずつ、状態・操作・判定の値を自分のフォルダへ移す（2b） | 9〜10 本 |
| 3. UI の統一 | 5 章の部品を作り、ミニゲームを 1 つずつ置き換える。各 PR に前後の画像を付ける | 6〜8 本 |

- ふるまいを変えない PR（段階 1・2）と、見た目を変える PR（段階 3）は分ける
- 段階 1・2 の PR は、状態遷移と判定を触るので `監査レーン` のラベルを付ける
- 各 PR で、いまのシナリオの通しの E2E（`e2e/journey/vue-full-run.spec.ts`）が通ることを確かめる

## 7. まだ決まっていないこと

- お助けキャラの電話、発熱者の数の表示、引き継ぎメモ、赤い帯を、シナリオの「飾り」としてどこまで一般の形にするか（段階 1 で、切れるようにするところまでは行う）
- 集計（`apps/worker/aggregation/*.sql`、`debrief.ts`）を、どのシナリオでも使える形にするか、シナリオごとに持つか
