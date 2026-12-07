import { stage5ChartPatient, stage5FeverRows } from "@hell-ict/content";
import { describe, expect, it, vi } from "vitest";

import { containsPii, detectPii, PII_REDACTION, piiPatterns, redactPii } from "../src/pii.js";

/**
 * A scenario whose protected data does not come from the Stage 5 material: the gate and the
 * redaction must look for these values only. The family list is empty, which must look for no
 * family name at all (an empty pattern would match every text).
 */
const data = vi.hoisted(() => ({
  patientNames: ["試験 花子", "見本 次郎", "Q.A 三郎", "見本(仮) 四郎"],
  birthDates: ["2001年2月3日", "1999年03月10日"],
  familyNames: [],
}));

vi.mock("@hell-ict/content", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  protectedData: data,
}));

describe("Stage 5 の教材を使わない protectedData", () => {
  it("検知パターンは protectedData の値だけから作り、空の一覧の種類は作らない", () => {
    expect(piiPatterns.map(({ label }) => label)).toEqual(["患者氏名", "生年月日", "電話番号"]);
  });

  it.each(["試験 花子", "試験花子", "試験　花子", "見本  次郎"])(
    "protectedData の氏名「%s」を止める",
    (name) => {
      expect(detectPii(`${name}さんの件`)).toBe("患者氏名");
    },
  );

  it.each(["2001年2月3日", "2001/02/03", "2001-2-3", "2001.2.3"])(
    "protectedData の生年月日「%s」を止める",
    (dob) => {
      expect(detectPii(`${dob}生まれ`)).toBe("生年月日");
    },
  );

  it.each(["1999年3月10日", "1999年03月10日", "1999/3/10", "1999-03-10"])(
    "ゼロ詰めで書いた生年月日も、ゼロ詰めしない表記「%s」とともに止める",
    (dob) => {
      expect(detectPii(`${dob}生まれ`)).toBe("生年月日");
    },
  );

  it("氏名の正規表現の記号は文字どおりに探す", () => {
    expect(detectPii("Q.A三郎さん")).toBe("患者氏名");
    expect(detectPii("見本(仮)四郎さん")).toBe("患者氏名");
    expect(detectPii("QxA三郎さん")).toBeNull();
    expect(detectPii("見本仮四郎さん")).toBeNull();
  });

  it("電話番号は値を持たなくても汎用の型で止める", () => {
    expect(detectPii("連絡先は090-1111-2222")).toBe("電話番号");
  });

  it("Stage 5 の教材の氏名・生年月日・家族は、protectedData に無いので止めない", () => {
    for (const { name } of stage5FeverRows) expect(detectPii(`${name}さん`)).toBeNull();
    expect(detectPii(`${stage5ChartPatient.dob}生まれ`)).toBeNull();
    expect(detectPii(`${stage5ChartPatient.familyName}様`)).toBeNull();
  });

  it("個人情報の無い文は止めない（空の家族の一覧がすべてに当たらない）", () => {
    expect(detectPii("発熱の一覧を整えてください")).toBeNull();
    expect(detectPii("")).toBeNull();
  });

  it("伏せ字と JSON の検査も protectedData の値で働く", () => {
    expect(redactPii("試験 花子さん（2001年2月3日生）")).toBe(
      `${PII_REDACTION}さん（${PII_REDACTION}生）`,
    );
    expect(redactPii("発熱の一覧")).toBe("発熱の一覧");
    expect(containsPii({ memo: { deep: ["見本次郎さん"] } })).toBe(true);
    expect(containsPii({ memo: "発熱の一覧" })).toBe(false);
  });
});
