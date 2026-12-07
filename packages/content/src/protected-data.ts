import type { ProtectedData } from "./schemas.js";
import { stage5ChartPatient, stage5FeverRows } from "./stage5.js";

/**
 * 伏せ字と送信前の検査が探す個人情報（シナリオ全体の設定。決まりは protectedDataSchema）。
 * このシナリオでは Stage 5 の教材から組み立てる。発熱患者一覧の氏名と、カルテの患者の
 * 生年月日・家族の氏名。画面に出す教材と同じ値から作るので、片方だけ直す事態が起きない。
 */
export const protectedData = {
  patientNames: stage5FeverRows.map((row) => row.name),
  birthDates: [stage5ChartPatient.dob],
  familyNames: [stage5ChartPatient.familyName],
} as const satisfies ProtectedData;
