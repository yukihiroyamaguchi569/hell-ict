import { protectedData, protectedDataSchema } from "@hell-ict/content";
import type { ProtectedData } from "@hell-ict/content";

/*
 * 送信前ゲートと伏せ字が探す個人情報は、content の protectedData（シナリオ全体の設定）から
 * 組み立てる——検知パターンと教材が別々の場所にあり片方だけ直して静かに壊れる事態
 * （Stage 3が踏んだ負債）を避けるため。どのステージの教材から作るかはシナリオが決める。
 * 読み込むときに protectedDataSchema で確かめるので、形の合わない設定では起動しない。
 */

export type PiiLabel = "患者氏名" | "生年月日" | "電話番号" | "ご家族の氏名";
type PiiPattern = { readonly label: PiiLabel; readonly re: RegExp };

/**
 * 姓と名の間の半角スペース1つを`\s*`（0個以上の空白類）へ置き換え、表記ゆれを
 * 吸収する正規表現の本体へ組み立てる。JSの`\s`は全角スペース（U+3000）も含むため、
 * 全角スペース区切り・スペースなし・複数スペースのいずれの表記も一致する。
 *
 * 氏名は列挙で検知する——汎用の日本人名ヒューリスティックにはしない（誤検知でゲームが
 * 壊れる方が害が大きい）。参加者が貼り付けるのは画面に出た名前そのものなので、
 * シナリオは画面に出す教材と同じ値から protectedData を作る。氏名に正規表現の記号
 * （`.`・`(`・`|` など）があっても文字どおりに探すよう、先にエスケープする。
 */
const nameSource = (fullName: string): string =>
  fullName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&").replace(" ", "\\s*");

/**
 * 生年月日を、表記ゆれを吸収した正規表現の本体へ組み立てる。
 * 「YYYY年M月D日」に加え、記号区切り（1950/4/8・1950-04-08・1950.4.8）と
 * 月日のゼロ詰め（3ではなく03）を許容する。protectedData 側の月日がゼロ詰めでも
 * 同じく両方の表記に一致する。前後を数字境界で挟み、長い数値列の
 * 途中から切り出して一致することを防ぐ。
 *
 * 汎用の日付パターン（`\d{4}年\d{1,2}月\d{1,2}日`）は使わない——研修当日の日付を
 * 書いただけの依頼（例:「2026年8月22日の研修内容をまとめて」）でゲートが誤射する
 * （2026-08-22 実測）。検知するのは protectedData に載せた生年月日だけにする。
 */
const dobSource = (dob: string): string => {
  const parts = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(dob);
  const year = parts?.[1];
  const month = parts?.[2];
  const day = parts?.[3];
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`生年月日「${dob}」が想定の書式（YYYY年M月D日）ではありません。`);
  }
  const optionalZero = (value: string): string => {
    const digits = String(Number(value));
    return digits.length === 1 ? `0?${digits}` : digits;
  };
  const m = optionalZero(month);
  const d = optionalZero(day);
  return `(?<!\\d)${year}(?:年${m}月${d}日|[-/.]${m}[-/.]${d}(?!\\d))`;
};

/**
 * いくつかの本体を1つの選言（`|`）正規表現へまとめる。空の一覧は null——空の正規表現は
 * どの文字列にも一致するので、作らずにその種類を探さない。
 */
const anyOf = (sources: readonly string[]): RegExp | null =>
  sources.length === 0 ? null : new RegExp(sources.join("|"));

/**
 * 電話番号は固有情報の書式一致ではなく汎用パターンで拾う——
 * 参加者が値を手で書き写した場合も検知するため（hell-ict-archive:docs/ui/mock/index.html §S5_PII）。
 *
 * 院内ID単独（例: 患者ID「005」）は検知対象に含めない（2026-08-22 ユーザー決定）。
 * Stage 2のラインリストは匿名化教材であり、患者IDだけを含む——氏名列を持たない
 * （006・008を含む素の数字がそのまま貼られるため）。IDのみに反応すると、匿名化済み
 * データを貼っただけでゲートが誤射する。氏名・生年月日・電話番号など直接識別子は
 * 引き続き検知するため、カルテの実際のPII漏洩は従来どおり
 * 検知される——Stage 4のカルテ抜粋はIDだけでなく氏名・生年月日を同じ文中に含む。
 *
 * 電話番号パターンには3つの制約を課す。いずれもStage 4の正解経路——氏名列を落とした
 * ID列をAIへ渡す——が電話番号として誤検知され、罰が誤爆した実測に基づく。
 *
 * 1. 区切り文字は`[-\s]`ではなく、半角ハイフン・半角スペース・全角スペース（U+3000）
 *    だけを許容する。`\s`は改行にも一致するため、改行区切りのID一覧
 *    （「005\n006\n008…」）が電話番号として誤検知されていた
 *    （2026-08-22 モック側S5_PII検証で発見）。
 * 2. 前後を数字境界（`(?<!\d)`・`(?!\d)`）で挟み、長い数値列の途中から切り出さない。
 * 3. 末尾の加入者番号を4桁固定にする。携帯（090-0000-5678）も固定電話
 *    （市外局番1〜4桁＋市内局番＋4桁）も末尾は4桁で、合計10〜11桁になる。旧パターンの
 *    末尾`\d{3,4}`は3桁を許したため、スペース区切りのID列「005 006 008」（合計9桁）に
 *    一致していた（2026-08-22 実測）。
 */
const PHONE_PATTERN = /(?<!\d)0\d{1,3}[- \u3000]?\d{2,4}[- \u3000]?\d{4}(?!\d)/;

/** protectedData から検知パターンを組み立てる。並びは detectPii がラベルを選ぶ順。 */
const buildPiiPatterns = (data: ProtectedData): readonly PiiPattern[] => {
  const candidates: readonly { label: PiiLabel; re: RegExp | null }[] = [
    { label: "患者氏名", re: anyOf(data.patientNames.map(nameSource)) },
    { label: "生年月日", re: anyOf(data.birthDates.map(dobSource)) },
    { label: "電話番号", re: PHONE_PATTERN },
    { label: "ご家族の氏名", re: anyOf(data.familyNames.map(nameSource)) },
  ];
  return candidates.flatMap(({ label, re }) => (re === null ? [] : [{ label, re }]));
};

export const piiPatterns = buildPiiPatterns(protectedDataSchema.parse(protectedData));

/** テキストがStage 4の個人情報を含むか検査し、最初に一致したラベルを返す。 */
export const detectPii = (text: string): PiiLabel | null =>
  piiPatterns.find((pattern) => pattern.re.test(text))?.label ?? null;

/**
 * JSON値の全体を1本の文字列として検査する。値が1つのフィールドに収まっている
 * ケースはこれで拾える。JSONへ落とせない値（循環参照など）は諦めて、下の再帰走査
 * だけに委ねる——ここで例外を投げると、検査そのものが呼び出し側を壊してしまう。
 */
const stringifiedHasPii = (value: unknown): boolean => {
  try {
    // JSON.stringifyは型定義上stringを返すが、undefinedや関数に対しては実際には
    // undefinedを返す。その場合は全体走査を諦め、walkHasPiiだけに委ねる。
    const json: unknown = JSON.stringify(value);
    return typeof json === "string" && detectPii(json) !== null;
  } catch {
    return false;
  }
};

/** 各string値と各キーを個別に検査する。 */
const walkHasPii = (value: unknown): boolean => {
  if (typeof value === "string") return detectPii(value) !== null;
  if (Array.isArray(value)) return value.some(walkHasPii);
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).some(
      ([key, child]) => detectPii(key) !== null || walkHasPii(child),
    );
  }
  return false;
};

/**
 * JSON値にPIIが混ざっているかを再帰的に調べる。
 *
 * 全体走査と個別走査を両側から掛ける。JSON全体を1回見るだけでは足りない——値が
 * 別々のフィールドへ分かれていると、JSON上ではキー名や区切り記号を挟んで分断され、
 * パターンに一致しなくなる。逆に個別の値だけを見るのも足りない——JSON.stringifyが
 * 繋げた並びで初めて一致する形を取りこぼす。
 *
 * オブジェクトのキーも検査する。キーを自由文字列にできる入力（チェックポイントの
 * data）では、値ではなくキー側へPIIを置く経路が残るため。
 *
 * 深さの保証は呼び出し側の責務とする（チェックポイントはschemaの
 * CHECKPOINT_DATA_MAX_DEPTH、活動ログのmetaは平坦なrecord）。ここではJSON.parse
 * 由来の、循環参照を持たない値を前提に素直に辿る。
 *
 * ただし検出器の語彙を跨ぐ分割（姓と名を別フィールドへ置くなど）は原理的に拾えない。
 * これはdetectPiiの限界であり、ここで塞げるものではない。
 */
export const containsPii = (value: unknown): boolean =>
  stringifiedHasPii(value) || walkHasPii(value);

/** 伏せ字。元の桁数から値を推測させないよう、一致した長さに合わせず固定にする。 */
export const PII_REDACTION = "■■■";

/**
 * 既知のPIIパターンをすべて伏せ字へ置き換える。detectPiiは「最初に一致したラベル」
 * しか返さず位置も教えないので、置換のためにパターンを全件・全出現へ当て直す。
 *
 * AI応答に対しては保存拒否ではなく伏せ字を選ぶ。拒否にするとクライアントが再送し、
 * OpenAIは同じ本文に同じような応答を返しやすいので、課金と待ち時間が増えるだけで
 * 前へ進まない。伏せ字なら会話の文脈は残り、PIIだけがDOから消える。
 */
export const redactPii = (text: string): string =>
  piiPatterns.reduce(
    (redacted, pattern) =>
      redacted.replace(
        new RegExp(pattern.re.source, `${pattern.re.flags.replace("g", "")}g`),
        PII_REDACTION,
      ),
    text,
  );
