import { z } from "zod";

import { LAST_STAGE_POSITION } from "../game/stage-order.js";
import {
  commandIdSchema,
  resetGenerationSchema,
  revisionSchema,
  teamCodeSchema,
} from "./team-state.js";
import { viewIdSchema } from "./view.js";

/**
 * `data`のJSON化サイズ上限。ステージ固有の状態はサーバーから見て不透明なので、
 * 中身ではなく大きさだけを制約する——1チーム1 Durable ObjectのSQLiteへ毎オート
 * セーブで書き込むため、際限なく太らせない。
 */
export const CHECKPOINT_DATA_MAX_BYTES = 64 * 1024;

/** 上限超過をWorkerが400（他のschema違反と区別した文言）へ写すための識別子。 */
export const CHECKPOINT_DATA_TOO_LARGE_MESSAGE = "チェックポイントのdataが大きすぎます。";

/**
 * `elapsedMs`の上限。研修は120分だが、休憩・中断からの再開・延長で伸びる余地を残し、
 * 桁違いの値（クライアントの時計計算の壊れ、細工）だけを弾く幅にする。
 */
export const CHECKPOINT_ELAPSED_MAX_MS = 24 * 60 * 60 * 1000;

/**
 * `data`の入れ子の深さ上限。ステージ固有の状態は平坦〜数段のオブジェクトで足りる。
 * 深い値を再帰schemaへそのまま渡すとRangeErrorになり、検証が例外で落ちて400へすら
 * 写せないため、再帰parseの前に反復で深さを数えて弾く。
 */
export const CHECKPOINT_DATA_MAX_DEPTH = 8;

const jsonByteLength = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).length;

/** 入れ子をたどる対象（配列・オブジェクト）の中身。それ以外は葉として扱う。 */
const childrenOf = (node: unknown): unknown[] => {
  if (Array.isArray(node)) return node;
  if (typeof node === "object" && node !== null) return Object.values(node);
  return [];
};

/**
 * `root`直下を深さ1として、`limit`段を超える値があるかを再帰せず1段ずつ広げて判定する。
 * 走査はlimit+1段で打ち切るので、深さ数千の入力でもスタックを消費しない。
 */
const exceedsDepth = (root: Record<string, unknown>, limit: number): boolean => {
  let level = childrenOf(root);
  for (let depth = 1; depth < limit && level.length > 0; depth += 1) {
    level = level.flatMap(childrenOf);
  }
  return level.flatMap(childrenOf).length > 0;
};

/** JSONとして往復できる値。zodの再帰schemaは型注釈を要求するため、ここだけは手で書く。 */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    // zod 4のz.number()は非有限値を受け付けないので、Infinity・NaNはここで落ちる。
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

const jsonRecordSchema = z.record(z.string(), jsonValueSchema);

/**
 * 保存を拒否した理由。HTTPエラーの`code`としてそのまま返すため、schemaを情報源にする
 * （`schemas/http-error.ts`が同じ値を取り込む）——クライアントは文言ではなくこの値で
 * 分岐する。conflictは取り直して再送、*-regressionは巻き戻した状態を送り直さない。
 */
export const CHECKPOINT_REJECTION_REASONS = [
  "conflict",
  "trap-regression",
  "elapsed-regression",
  "pos-regression",
  "data-regression",
  // ゲームマスターのリセットより前に入室した端末からの保存。CASや単調マージでは
  // 止められない——リセットで状態が空になった後は、どんな古いbodyも「初回保存」として
  // 通ってしまう。世代番号で持ち主ごと弾く。
  "stale-generation",
] as const;

export const checkpointRejectionReasonSchema = z.enum(CHECKPOINT_REJECTION_REASONS);

/**
 * 画面idの体系の版。2026-09-06（Issue #118）に内部名を表示番号へ揃えたのが版2で、
 * それより前に保存されたbodyはこのキーを持たない——読む側は「マーカーが無ければ旧番号」
 * とだけ見て判別する（罠フラグのキーの有無のような間接的な手掛かりに頼らない。
 * 旧bodyがtrapを欠いていた場合や、将来trapの形が変わった場合に判別が黙って崩れる）。
 *
 * 既定値を持たせてあるのは、読み替えを通ったbodyが次の保存で版2として書き戻され、
 * 以後は判別そのものが要らなくなるようにするため。番号を振り直すことがあれば、
 * この値を上げて legacy-ids.ts の対応表を足す。
 */
export const CHECKPOINT_IDS_VERSION = 2;

/** 罠の発動済みフラグ。Stage 3・Stage 5のどちらも1回だけ発動する（企画書§6）。 */
export const checkpointTrapSchema = z.object({ s3Used: z.boolean(), s5Used: z.boolean() }).strict();

export const checkpointBodySchema = z
  .object({
    // 既知の画面idだけを受ける。自由文字列だと表示用の列がPIIの抜け道になる。
    view: viewIdSchema,
    // 画面idの体系の版。省略は「読み替え済み」として版2で埋める——ここへ届く前に
    // normalizeLegacyCheckpointBodyを通す約束で、あちらはマーカーの無いbodyを必ず
    // 旧体系として直したうえでマーカーを立てるので、素の旧bodyがこの既定に
    // 救われることはない。2以外の値（将来の版、壊れた値）はここで拒否する
    // ——読み替え側もマーカーが立っているbodyには手を触れない。
    idsVersion: z.literal(CHECKPOINT_IDS_VERSION).default(CHECKPOINT_IDS_VERSION),
    pos: z.number().int().min(0).max(LAST_STAGE_POSITION),
    elapsedMs: z.number().int().nonnegative().max(CHECKPOINT_ELAPSED_MAX_MS),
    trap: checkpointTrapSchema,
    // dataの世代番号。クライアントがdataを書き換えるたび単調に増やす。posだけでは
    // 同じ停留所の中の前後関係が分からず、離脱時flushの単調マージで「同じposなら
    // 受信側」を採ると、古いタブのflushが新しいdata（罰の進行状態など）を巻き戻せる。
    // 既定0は、この項目を送らない古いクライアントとの互換。上限を置くのは、
    // Number.MAX_SAFE_INTEGERまで送られると以後の`+1`が精度を失って単調でなくなり、
    // 世代番号として機能しなくなるため（クライアントは1ずつしか増やさないので、
    // この値へ到達すること自体が異常入力である）。
    dataRevision: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1)
      .default(0),
    // ステージ固有の状態は不透明なまま預かる。サーバーは形を解釈せず、
    // 大きさだけを見る——ステージ実装のたびにschemaを追う運用にしないため。
    // ただし値はJSONとして往復できるものに限る。素通しにするとInfinity・NaN・
    // undefined・関数がすり抜け、保存時のJSON.stringifyで黙ってnullや欠落に化けて、
    // 復元した状態が保存した状態と食い違う。
    // 検証は再帰schemaで行い、静的な型はRecord<string, unknown>のまま浅く保つ——
    // 再帰型をそのまま推論させると、DOのRPC型（Rpc.Serializable）を通す時点で
    // TS2589（型の展開が深すぎる）になるため。値の解釈はステージ実装側の責務。
    data: z
      .record(z.string(), z.unknown())
      // 深さ検査を先に、abortで打ち切ってから再帰parseへ進む。順序を入れ替えると、
      // 深すぎる値が再帰schemaへ届いてRangeErrorになる。
      .refine((value) => !exceedsDepth(value, CHECKPOINT_DATA_MAX_DEPTH), { abort: true })
      .refine((value) => jsonRecordSchema.safeParse(value).success, { abort: true })
      .refine((value) => jsonByteLength(value) <= CHECKPOINT_DATA_MAX_BYTES, {
        error: CHECKPOINT_DATA_TOO_LARGE_MESSAGE,
      }),
  })
  .strict();

export const checkpointSnapshotSchema = z
  .object({
    teamCode: teamCodeSchema,
    revision: revisionSchema,
    savedAt: z.iso.datetime(),
    body: checkpointBodySchema,
  })
  .strict();

export const saveCheckpointCommandSchema = z
  .object({
    type: z.literal("save-checkpoint"),
    commandId: commandIdSchema,
    expectedRevision: revisionSchema,
    // 入室時に受け取ったリセット世代。commandの外側に置き、bodyには含めない
    // ——bodyは指紋を取って保存する正典データで、世代は「誰の保存か」を見る封筒である。
    generation: resetGenerationSchema,
    body: checkpointBodySchema,
    // 離脱時のkeepalive送信であることの印。応答を待てない経路なので、revisionの
    // CASで弾かず単調マージで確定させる（domain/checkpoint.tsのmergeCheckpoint）。
    flush: z.boolean().optional(),
  })
  .strict();

export const saveCheckpointResultSchema = z.object({ snapshot: checkpointSnapshotSchema }).strict();

/** GET応答。`serverNow`はクライアントが経過時間の基準をサーバーへ合わせるために返す。 */
export const checkpointStateSchema = z
  .object({
    checkpoint: checkpointSnapshotSchema.nullable(),
    serverNow: z.iso.datetime(),
  })
  .strict();

export type CheckpointRejectionReason = z.infer<typeof checkpointRejectionReasonSchema>;
export type CheckpointTrap = z.infer<typeof checkpointTrapSchema>;
export type CheckpointBody = z.infer<typeof checkpointBodySchema>;
export type CheckpointSnapshot = z.infer<typeof checkpointSnapshotSchema>;
export type SaveCheckpointCommand = z.infer<typeof saveCheckpointCommandSchema>;
export type SaveCheckpointResult = z.infer<typeof saveCheckpointResultSchema>;
export type CheckpointState = z.infer<typeof checkpointStateSchema>;
