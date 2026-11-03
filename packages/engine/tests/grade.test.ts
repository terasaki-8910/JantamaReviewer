import { describe, expect, it } from 'vitest';

import {
  GRADES,
  GRADE_LOWER_BOUNDS,
  gradeBoundTexts,
  gradeIndexOf,
  gradeLabel,
  gradeOfRating,
  gradeOfScore,
  roundScore,
  summarizeGradeAgreement,
} from '../src/grade';
import { formatRating } from '../src/rating';
import { loadMakaDataset } from './helpers/csv';

describe('E-13 段階（E を含む14段階）', () => {
  it('E-13 段階は S+, S, S-, A+, A, A-, B+, B, B-, C+, C, C-, D, E の14段階で、E が 0、S+ が 13', () => {
    expect([...GRADES].reverse()).toEqual(['S+', 'S', 'S-', 'A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D', 'E']);
    expect(GRADES).toHaveLength(14);
    expect(GRADES[0]).toBe('E');
    expect(GRADES[13]).toBe('S+');
  });

  it('E-13 段階の名前と添字の変換（大文字小文字は区別しない）', () => {
    expect(gradeIndexOf('S+')).toBe(13);
    expect(gradeIndexOf('s+')).toBe(13);
    expect(gradeIndexOf('c-')).toBe(2);
    expect(gradeIndexOf('E')).toBe(0);
    expect(gradeIndexOf('Z')).toBeNull();
    expect(gradeIndexOf('')).toBeNull();
    expect(gradeLabel(0)).toBe('E');
    expect(gradeLabel(13)).toBe('S+');
    expect(() => gradeLabel(14)).toThrow(RangeError);
    expect(() => gradeLabel(-1)).toThrow(RangeError);
    expect(() => gradeLabel(1.5)).toThrow(RangeError);
  });
});

describe('E-60 段階の区切り（決まった表。2026-11-03 の答え「1文字 10 点」）', () => {
  it('E-60 区切りは 95・90・87・83・80・77・73・70・67・63・60・57・50 で、上の段階から順に S+〜D、50 未満は E', () => {
    expect(GRADE_LOWER_BOUNDS.map((b) => [b.grade, b.min])).toEqual([
      ['S+', 95],
      ['S', 90],
      ['S-', 87],
      ['A+', 83],
      ['A', 80],
      ['A-', 77],
      ['B+', 73],
      ['B', 70],
      ['B-', 67],
      ['C+', 63],
      ['C', 60],
      ['C-', 57],
      ['D', 50],
    ]);
    // 区切りの段階は、上から GRADES の逆順に 1 つずつ並ぶ（E は下限なし）
    expect(GRADE_LOWER_BOUNDS.map((b) => b.grade)).toEqual([...GRADES].reverse().slice(0, 13));
  });

  it('E-60 下限を含む: 95 は S+、94.9 は S、90 は S、89.9 は S-、87 は S-、86.9 は A+、80 は A、79.9 は A-、50 は D、49.9 は E', () => {
    const cases: [number, string][] = [
      [100, 'S+'],
      [95, 'S+'],
      [94.9, 'S'],
      [93, 'S'],
      [90, 'S'],
      [89.9, 'S-'],
      [87, 'S-'],
      [86.9, 'A+'],
      [83, 'A+'],
      [82.9, 'A'],
      [80, 'A'],
      [79.9, 'A-'],
      [77, 'A-'],
      [76.9, 'B+'],
      [73, 'B+'],
      [70, 'B'],
      [67, 'B-'],
      [63, 'C+'],
      [60, 'C'],
      [57, 'C-'],
      [56.9, 'D'],
      [50, 'D'],
      [49.9, 'E'],
      [0, 'E'],
    ];
    for (const [score, grade] of cases) expect(gradeOfScore(score), String(score)).toBe(grade);
  });

  it('E-60 依頼の例: Rating 93 は S（S- ではない）。90 以上は S、95 以上は S+、87〜90 は S-、83〜87 は A+、80〜83 は A', () => {
    expect(gradeOfScore(93)).toBe('S');
    expect(gradeOfScore(92.1)).toBe('S');
    expect(gradeOfScore(96.4)).toBe('S+');
    expect(gradeOfScore(88.2)).toBe('S-');
    expect(gradeOfScore(84.5)).toBe('A+');
    expect(gradeOfScore(81.3)).toBe('A');
  });

  it('E-60 点数は画面の Rating と同じ小数 1 桁に丸めてから当てる（89.95 は「90.0」と出るので S）', () => {
    expect(roundScore(89.95)).toBe(90);
    expect(gradeOfScore(89.95)).toBe('S');
    expect(gradeOfScore(89.94)).toBe('S-');
    expect(gradeOfScore(94.95)).toBe('S+');
    expect(gradeOfScore(49.95)).toBe('D');
    // Rating（0 から 1）から: 画面の文字と同じ値で決まる
    for (const rating of [0.8995, 0.9, 0.86999, 0.5, 0.49949]) {
      expect(gradeOfRating(rating), String(rating)).toBe(gradeOfScore(Number(formatRating(rating))));
    }
  });

  it('E-60 点数が上がって段階が下がることはない（0 から 100 を 0.01 刻みで確かめる）', () => {
    let previous = -1;
    for (let i = 0; i <= 10000; i += 1) {
      const index = gradeIndexOf(gradeOfScore(i / 100)) as number;
      expect(index).toBeGreaterThanOrEqual(previous);
      previous = index;
    }
    expect(previous).toBe(13);
  });

  it('E-60 数でない点数は RangeError', () => {
    expect(() => gradeOfScore(Number.NaN)).toThrow(RangeError);
    expect(() => gradeOfScore(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('E-60 区切りの言い方（説明のアイコンに並べる）', () => {
    expect(gradeBoundTexts()).toEqual([
      'S+ 95 以上',
      'S 90〜95',
      'S- 87〜90',
      'A+ 83〜87',
      'A 80〜83',
      'A- 77〜80',
      'B+ 73〜77',
      'B 70〜73',
      'B- 67〜70',
      'C+ 63〜67',
      'C 60〜63',
      'C- 57〜60',
      'D 50〜57',
      'E 50 未満',
    ]);
  });
});

describe('E-13 区切りの段階と MAKA の評価の一致', () => {
  it('E-13 analysis/maka-fit/dataset.csv（5半荘・67局）で、ぴったり 43%（29局）・±1段階以内 67%（45局）', () => {
    const rows = loadMakaDataset();
    expect(rows).toHaveLength(67);
    expect(new Set(rows.map((r) => r.game)).size).toBe(5);
    const predicted = rows.map((r) => gradeIndexOf(gradeOfScore(Number(r.rating) * 100)) as number);
    const actual = rows.map((r) => gradeIndexOf(r.grade ?? '') as number);
    const agreement = summarizeGradeAgreement(predicted, actual);
    expect(agreement.count).toBe(67);
    // 小数 1 桁に丸めるので、82.96（83.0 と出る）は A+、79.99（80.0 と出る）は A になる（丸めないと、ぴったり 31 局）
    expect(agreement.exact * 67).toBeCloseTo(29, 9);
    expect(agreement.withinOne * 67).toBeCloseTo(45, 9);
    expect(Math.round(agreement.exact * 100)).toBe(43);
    expect(Math.round(agreement.withinOne * 100)).toBe(67);
  });

  it('E-13 一致の度合い: ぴったり・±1・±2・平均のずれ', () => {
    const r = summarizeGradeAgreement([3, 6, 9, 0, 13], [3, 5, 7, 2, 13]);
    // ずれは 0, 1, 2, 2, 0
    expect(r.count).toBe(5);
    expect(r.exact).toBeCloseTo(2 / 5, 12);
    expect(r.withinOne).toBeCloseTo(3 / 5, 12);
    expect(r.withinTwo).toBeCloseTo(1, 12);
    expect(r.meanAbsoluteError).toBeCloseTo(1, 12);
    expect(() => summarizeGradeAgreement([1], [1, 2])).toThrow(RangeError);
    expect(Number.isNaN(summarizeGradeAgreement([], []).exact)).toBe(true);
  });
});
