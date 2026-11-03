/**
 * 段階の区切りと MAKA の評価の一致（U-31、R11-13）の単体試験。画面の部分（局の評価の表の下の 1 行）は
 * MakaAgreement.test.tsx、実ブラウザでの見え方は tests/browser/hanchan.browser.test.ts が確かめる。
 *
 * - 入力の作り方（`agreementInputOf`）: MAKA の評価を入れた局だけ・点数のある局だけ・並びは半荘の名前の順
 * - 半荘のまとめの覚え方（`SummaryStore`）: 最初は基礎の 67 局の一致。評価を入れると数え直す。段階は決まった区切りのままで、
 *   付け直さない。変わらなければ、数え直さない。消した半荘の評価は数えない。基礎と同じ半荘の局の評価は、基礎の記録を置き換える
 */
import {
  MAKA_BASE_RECORDS,
  baseMakaAgreement,
  gradeOfScore,
  makaAgreement,
  parseReportText,
  percentOf,
  summarizeHanchan,
  type Grade,
  type MakaAgreement,
} from '@jantama/engine';
import { describe, expect, it, vi } from 'vitest';

import type { MakaGrades } from '../api/types';
import { REPORT_TEXTS } from '../../tests/fake-sessions';
import { FX4_TEXT } from '../../tests/import-fixtures';
import { agreementInputOf, agreementSignature } from './makaAgreement';
import { SummaryStore, summarizeReportText } from './sessionSummaries';

const F9DA = 'f9da87cbcd7af5e9';

const session = (id: string, maka: MakaGrades['kyokus'] = {}) => ({
  id,
  report_path: `C:\\data\\games\\${id}\\report.json`,
  maka: { kyokus: maka },
});

const noPause = () => Promise.resolve();

/** 局の鍵（k<局の通し番号>h<本場>）。FX-4: 東1局 k0h0・東2局 k1h0・東2局1本場 k1h1・東3局 k2h0・東3局1本場 k2h1。 */
const FX4_KEYS = ['k0h0', 'k1h0', 'k1h1', 'k2h0', 'k2h1'];

function storeOf(texts: Record<string, string>): SummaryStore {
  return new SummaryStore(async (id) => texts[id] ?? null, noPause);
}

async function settle(store: SummaryStore, ids: string[]) {
  await vi.waitFor(() => {
    for (const id of ids) expect(store.getSnapshot().get(id)?.status, id).toBe('ready');
  });
}

const percents = (agreement: MakaAgreement) => [percentOf(agreement.exact), percentOf(agreement.withinOne)];

function gradesOf(store: SummaryStore, id: string): Array<Grade | null> {
  const state = store.getSnapshot().get(id);
  if (state?.status !== 'ready') throw new Error(`まとめが無い: ${id}`);
  return state.summary.kyokus.map((k) => k.grade);
}

function readySummary(text: string) {
  const state = summarizeReportText(text);
  if (state.status !== 'ready') throw new Error('読めない');
  return state.summary;
}

describe('U-31 一致の入力（agreementInputOf）', () => {
  it('MAKA の評価を入れた局だけが記録になる（点数は Rating の 100 倍）。入れていない半荘は、入力に出ない', () => {
    const fx4 = readySummary(FX4_TEXT);
    const input = agreementInputOf([
      { sessionId: 'a', summary: fx4, maka: { k1h1: 'A-', k2h0: 'S' } },
      { sessionId: 'b', summary: fx4, maka: {} },
    ]);
    expect(input.users.map((u) => [u.sessionId, u.label, u.grade])).toEqual([
      ['a', '東2局1本場', 'A-'],
      ['a', '東3局', 'S'],
    ]);
    expect(input.users[0]?.score).toBeCloseTo((fx4.kyokus[2]?.rating as number) * 100, 9);
    // 半荘の突き合わせに使う局（点数のあるすべての局）は、評価を入れた半荘だけ
    expect(input.sessions.map((s) => [s.sessionId, s.kyokus.length])).toEqual([['a', 5]]);
  });

  it('知らない段階の名前・知らない局の鍵は、無いものとして扱う（保存した値が壊れていても止まらない）', () => {
    const fx4 = readySummary(FX4_TEXT);
    const input = agreementInputOf([{ sessionId: 'a', summary: fx4, maka: { k0h0: 'Z', k9h9: 'S', k1h0: 'B' } }]);
    expect(input.users.map((u) => [u.label, u.grade])).toEqual([['東2局', 'B']]);
  });

  it('並びは、半荘の名前の順（読み込みが終わる順に左右されない）。入力が空の印は空の文字列', () => {
    const fx4 = readySummary(FX4_TEXT);
    const a = agreementInputOf([
      { sessionId: 'b', summary: fx4, maka: { k0h0: 'S' } },
      { sessionId: 'a', summary: fx4, maka: { k0h0: 'A' } },
    ]);
    const b = agreementInputOf([
      { sessionId: 'a', summary: fx4, maka: { k0h0: 'A' } },
      { sessionId: 'b', summary: fx4, maka: { k0h0: 'S' } },
    ]);
    expect(a.users.map((u) => u.sessionId)).toEqual(['a', 'b']);
    expect(agreementSignature(a)).toBe(agreementSignature(b));
    expect(agreementSignature(agreementInputOf([]))).toBe('');
    expect(agreementSignature(a)).not.toBe(agreementSignature(agreementInputOf([{ sessionId: 'a', summary: fx4, maka: { k0h0: 'B' } }])));
  });

  it('判断の無い局（点数が無い）に入れた評価は、記録にならない', () => {
    const parsed = parseReportText(FX4_TEXT);
    if (!parsed.ok) throw new Error('読めない');
    const report = structuredClone(parsed.value);
    (report.review.kyokus[0] as { entries: unknown[] }).entries = [];
    const summary = summarizeHanchan(report);
    expect(summary.kyokus[0]?.rating).toBeNull();
    const input = agreementInputOf([{ sessionId: 'a', summary, maka: { k0h0: 'S', k1h0: 'B' } }]);
    expect(input.users.map((u) => u.label)).toEqual(['東2局']);
  });
});

describe('U-31 まとめの覚え方と、MAKA の評価との一致の数え直し（SummaryStore）', () => {
  it('最初は、基礎の 67 局の一致（ぴったり 43%・±1段階以内 67%）。まとめの段階は、決まった区切りのもの（93.0 は S）', async () => {
    const store = storeOf({ a: FX4_TEXT });
    expect(store.getAgreement()).toEqual(baseMakaAgreement());
    expect(store.getAgreement().recordCount).toBe(67);
    expect(percents(store.getAgreement())).toEqual([43, 67]);
    store.sync([session('a')]);
    await settle(store, ['a']);
    const state = store.getSnapshot().get('a');
    expect(state?.status === 'ready' && state.summary.grade).toBe('S');
    expect(gradesOf(store, 'a')).toEqual(['S+', 'S', 'A+', 'S', 'S']);
  });

  it('MAKA の評価を 1 つ入れると、局数が 68 になって数え直す。段階は替わらない（区切りは決まった表）', async () => {
    const store = storeOf({ a: FX4_TEXT, b: FX4_TEXT });
    store.sync([session('a'), session('b')]);
    await settle(store, ['a', 'b']);
    const before = gradesOf(store, 'a');
    const beforeAgreement = store.getAgreement();
    // 東2局1本場（Rating 86.5。区切りでは A+）を C- と入れる
    store.sync([session('a', { k1h1: 'C-' }), session('b')]);
    const agreement = store.getAgreement();
    expect(agreement).not.toBe(beforeAgreement);
    expect([agreement.recordCount, agreement.userCount]).toEqual([68, 1]);
    // 一致は、エンジンの makaAgreement と同じ値
    const summary = readySummary(FX4_TEXT);
    const expected = makaAgreement(
      [{ sessionId: 'a', label: '東2局1本場', score: (summary.kyokus[2]?.rating as number) * 100, grade: 'C-' }],
      [{ sessionId: 'a', kyokus: summary.kyokus.map((k) => ({ label: k.label, score: (k.rating as number) * 100 })) }],
    );
    expect(agreement).toEqual(expected);
    expect(percents(agreement)).toEqual([43, 66]);
    // 段階は、評価を入れた半荘も入れていない半荘も、そのまま
    expect(gradesOf(store, 'a')).toEqual(before);
    expect(gradesOf(store, 'b')).toEqual(before);
    const state = store.getSnapshot().get('a');
    if (state?.status !== 'ready') throw new Error('まとめが無い');
    for (const kyoku of state.summary.kyokus) expect(kyoku.grade).toBe(gradeOfScore((kyoku.rating as number) * 100));
    expect(state.summary.ratingText).toBe('93.0');
    expect(state.summary.grade).toBe('S');
  });

  it('評価を入れるたびに局数が 1 ずつ増え、入れ直すと同じ局の記録が替わり、消すと基礎の 67 局に戻る', async () => {
    const store = storeOf({ a: FX4_TEXT });
    store.sync([session('a')]);
    await settle(store, ['a']);
    const counts: number[] = [];
    const maka: MakaGrades['kyokus'] = {};
    for (const [i, key] of FX4_KEYS.entries()) {
      maka[key] = (['S', 'A', 'B', 'C', 'D'] as const)[i] as string;
      store.sync([session('a', { ...maka })]);
      counts.push(store.getAgreement().recordCount);
    }
    expect(counts).toEqual([68, 69, 70, 71, 72]);
    // 同じ局の評価を替える: 局数は同じで、一致が数え直される
    const before = store.getAgreement();
    store.sync([session('a', { ...maka, k0h0: 'S+' })]);
    expect(store.getAgreement().recordCount).toBe(72);
    expect(store.getAgreement()).not.toBe(before);
    // 全部消す: 基礎の 67 局の一致に戻る
    store.sync([session('a')]);
    expect(store.getAgreement()).toEqual(baseMakaAgreement());
    expect(percents(store.getAgreement())).toEqual([43, 67]);
  });

  it('評価が変わっていなければ、数え直さない（一覧を読み直すたびに、値は同じ）', async () => {
    const store = storeOf({ a: FX4_TEXT });
    store.sync([session('a', { k0h0: 'S' })]);
    await settle(store, ['a']);
    const agreement = store.getAgreement();
    const snapshot = store.getSnapshot();
    // 一覧を読み直すと、半荘の値は新しい物になるが、中身は同じ
    store.sync([session('a', { k0h0: 'S' })]);
    expect(store.getAgreement()).toBe(agreement);
    expect(store.getSnapshot()).toBe(snapshot);
  });

  it('まとめを読み終える前から入れてある評価は、読み終えたときに数える（起動のとき）', async () => {
    const store = storeOf({ a: FX4_TEXT });
    store.sync([session('a', { k0h0: 'S', k1h0: 'A' })]);
    expect(store.getAgreement().recordCount).toBe(67);
    await settle(store, ['a']);
    expect(store.getAgreement().recordCount).toBe(69);
    expect(store.getAgreement().userCount).toBe(2);
  });

  it('消した半荘（一覧に無い半荘）の評価は数えない。元に戻したら、また数える（D-3）', async () => {
    const store = storeOf({ a: FX4_TEXT, b: FX4_TEXT });
    store.sync([session('a', { k0h0: 'S' }), session('b', { k1h0: 'B' })]);
    await settle(store, ['a', 'b']);
    expect(store.getAgreement().recordCount).toBe(69);
    // b を消した（一覧から外れた）
    store.sync([session('a', { k0h0: 'S' })]);
    expect(store.getAgreement().recordCount).toBe(68);
    expect(store.getAgreement().userCount).toBe(1);
    // b を戻した
    store.sync([session('a', { k0h0: 'S' }), session('b', { k1h0: 'B' })]);
    await settle(store, ['a', 'b']);
    expect(store.getAgreement().recordCount).toBe(69);
  });

  it('基礎の半荘と同じ半荘（f9da…。中身が同じ）の局の評価は、基礎の記録を置き換える（局数は 67 のまま）', async () => {
    const store = storeOf({ x: REPORT_TEXTS.fx1a });
    store.sync([session('x')]);
    await settle(store, ['x']);
    // 東2局の MAKA は、基礎では S（区切りでは S+）。S+ と入れ直すと、ぴったりが 1 局増える
    const baseGrade = MAKA_BASE_RECORDS.find((r) => r.game === F9DA && r.label === '東2局')?.grade;
    expect(baseGrade).toBe('S');
    store.sync([session('x', { k1h0: 'S+' })]);
    const agreement = store.getAgreement();
    expect([agreement.recordCount, agreement.userCount, agreement.replacedCount]).toEqual([67, 1, 1]);
    expect(Math.round((agreement.exact as number) * 67)).toBe(30);
    // 基礎と同じ評価を入れ直しても、数は基礎だけのときと同じ
    store.sync([session('x', { k1h0: 'S' })]);
    expect(percents(store.getAgreement())).toEqual([43, 67]);
  });

  it('一致が替わるたびに、受け手に知らせる（外すと止まる）', async () => {
    const store = storeOf({ a: FX4_TEXT });
    let calls = 0;
    const off = store.subscribe(() => {
      calls += 1;
    });
    store.sync([session('a')]);
    await settle(store, ['a']);
    const before = calls;
    store.sync([session('a', { k0h0: 'S' })]);
    expect(calls).toBeGreaterThan(before);
    off();
    const done = calls;
    store.sync([session('a', { k0h0: 'B' })]);
    expect(calls).toBe(done);
  });
});

describe('U-31 数え直しは速い（局が 200 のとき。アプリの中で）', () => {
  it('MAKA の評価が 200 局ぶん（FX-4 の半荘 40 個に 5 局ずつ）のとき、1 つ入れ直してから数え直すまでが、300 ミリ秒以内', async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `20261009-19${String(i).padStart(2, '0')}00`);
    const all = (grade: string) => ({ k0h0: grade, k1h0: grade, k1h1: grade, k2h0: grade, k2h1: grade });
    const store = storeOf(Object.fromEntries(ids.map((id) => [id, FX4_TEXT])));
    store.sync(ids.map((id) => session(id, all('S'))));
    await settle(store, ids);
    expect(store.getAgreement().userCount).toBe(200);
    expect(store.getAgreement().recordCount).toBe(67 + 200);
    const times: number[] = [];
    for (let round = 0; round < 7; round += 1) {
      // 1 つの半荘の 5 局の評価を替えて、一覧を読み直す（評価を入れるたびに起きること）
      const grade = round % 2 === 0 ? 'A' : 'B';
      const start = performance.now();
      store.sync(ids.map((id, i) => session(id, i === 0 ? all(grade) : all('S'))));
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    const median = times[3] as number;
    console.log(`SummaryStore の数え直し（評価 200 局・半荘 40）: 中央値 ${median.toFixed(2)} ms、最大 ${(times[6] as number).toFixed(2)} ms`);
    expect(median).toBeLessThan(300);
  });
});
