/**
 * 段階（S+〜E の14段階）と、点数から段階への区切り（E-13、E-60、F10）。
 *
 * 点数は Mortal の Rating を 100 倍した値。区切りは決まった表（`GRADE_LOWER_BOUNDS`。2026-11-03 の答え「1文字 10 点」）で、
 * 局ごとも半荘全体も同じ表を使う。点数は、画面に出す Rating と同じ小数 1 桁に丸めてから当てる（「93.0」と出ているのに
 * 区切りの 1 つ下の段階にならないように）。
 * MAKA の評価は、この区切りとどれだけ合うか（ぴったり・±1段階以内）を数えるのに使う（maka-agreement.ts）。区切りは替えない。
 */

/** 段階。添字が小さいほど低く、E が 0、S+ が 13。 */
export const GRADES = ['E', 'D', 'C-', 'C', 'C+', 'B-', 'B', 'B+', 'A-', 'A', 'A+', 'S-', 'S', 'S+'] as const;
export type Grade = (typeof GRADES)[number];

export const MAX_GRADE_INDEX = GRADES.length - 1;

/** 段階の名前を添字（0 から 13）にする。大文字小文字は区別しない。知らない名前は null。 */
export function gradeIndexOf(label: string): number | null {
  const index = (GRADES as readonly string[]).indexOf(label.trim().toUpperCase());
  return index < 0 ? null : index;
}

/** 添字（0 から 13）を段階の名前にする。範囲外は RangeError。 */
export function gradeLabel(index: number): Grade {
  const grade = Number.isInteger(index) ? GRADES[index] : undefined;
  if (grade === undefined) throw new RangeError(`段階の添字は 0 から ${MAX_GRADE_INDEX} の整数です: ${index}`);
  return grade;
}

/** 区切りの 1 行: 点数（小数 1 桁に丸めたもの）が `min` 以上なら、その段階。 */
export interface GradeBound {
  readonly grade: Grade;
  readonly min: number;
}

/**
 * 段階の区切り（上の段階から順。E は下限なし）。S は 87 以上、A は 77〜87、B は 67〜77、C は 57〜67 で、
 * どの文字も -（3 点）・無印（3 点）・+（4 点）。D は 50〜57、E は 50 未満。下限を含む。
 */
export const GRADE_LOWER_BOUNDS: readonly GradeBound[] = [
  { grade: 'S+', min: 95 },
  { grade: 'S', min: 90 },
  { grade: 'S-', min: 87 },
  { grade: 'A+', min: 83 },
  { grade: 'A', min: 80 },
  { grade: 'A-', min: 77 },
  { grade: 'B+', min: 73 },
  { grade: 'B', min: 70 },
  { grade: 'B-', min: 67 },
  { grade: 'C+', min: 63 },
  { grade: 'C', min: 60 },
  { grade: 'C-', min: 57 },
  { grade: 'D', min: 50 },
];

/** 点数を、画面の Rating と同じ小数 1 桁に丸める（`formatRating` と同じ丸め方）。 */
export function roundScore(score: number): number {
  return Number(score.toFixed(1));
}

/** 点数（Rating の 100 倍）の段階。数でない点数は RangeError。 */
export function gradeOfScore(score: number): Grade {
  if (!Number.isFinite(score)) throw new RangeError(`点数が数ではありません: ${score}`);
  const rounded = roundScore(score);
  return GRADE_LOWER_BOUNDS.find((bound) => rounded >= bound.min)?.grade ?? 'E';
}

/** Rating（0 から 1）の段階。 */
export function gradeOfRating(rating: number): Grade {
  return gradeOfScore(rating * 100);
}

/** 区切りの言い方。例: 「S+ 95 以上」「S 90〜95」「E 50 未満」。説明のアイコンに並べる。 */
export function gradeBoundTexts(): string[] {
  const texts: string[] = [];
  GRADE_LOWER_BOUNDS.forEach((bound, i) => {
    const upper = GRADE_LOWER_BOUNDS[i - 1];
    texts.push(upper === undefined ? `${bound.grade} ${bound.min} 以上` : `${bound.grade} ${bound.min}〜${upper.min}`);
  });
  const lowest = GRADE_LOWER_BOUNDS[GRADE_LOWER_BOUNDS.length - 1];
  if (lowest !== undefined) texts.push(`E ${lowest.min} 未満`);
  return texts;
}

/** 区切りの段階と MAKA の評価の一致の度合い。割合は 0 から 1（比べる局が無ければ NaN）。 */
export interface GradeAgreement {
  count: number;
  /** 段階がぴったり同じ割合。 */
  exact: number;
  /** ±1段階以内の割合。 */
  withinOne: number;
  /** ±2段階以内の割合。 */
  withinTwo: number;
  /** 段階のずれの平均。 */
  meanAbsoluteError: number;
}

/** 区切りで決めた段階（添字）と、MAKA の評価（添字）を比べる。 */
export function summarizeGradeAgreement(predicted: readonly number[], actual: readonly number[]): GradeAgreement {
  if (predicted.length !== actual.length) throw new RangeError('段階と評価の数が違います');
  const n = predicted.length;
  let exact = 0;
  let one = 0;
  let two = 0;
  let sum = 0;
  predicted.forEach((p, i) => {
    const err = Math.abs(p - (actual[i] as number));
    if (err === 0) exact++;
    if (err <= 1) one++;
    if (err <= 2) two++;
    sum += err;
  });
  const ratio = (k: number): number => (n === 0 ? Number.NaN : k / n);
  return { count: n, exact: ratio(exact), withinOne: ratio(one), withinTwo: ratio(two), meanAbsoluteError: ratio(sum) };
}
