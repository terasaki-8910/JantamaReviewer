/**
 * 半荘を通して見る画面の文言・局の選択の数・行き先（replayModel.ts）の試験。FX-4（実際の半荘）の時間軸で確かめる。
 */
import { buildReplayTimeline, kyokuEntryStep, listReplayScenes, type KyokuEnd, type Seat } from '@jantama/engine';
import { describe, expect, it } from 'vitest';

import { gameOf } from '../../../tests/fake-study';
import {
  TABLE_CHROME_PX,
  READS_BAND_PX,
  barTitle,
  compactBelowHeight,
  deltaItems,
  formatSigned,
  kyokuCounts,
  kyokuShortLabel,
  mismatchName,
  replayNav,
  replayStops,
  resultText,
  sceneSubText,
  sceneTags,
  seatName,
  stepText,
  turnLabel,
} from './replayModel';

const game = gameOf('fx4');
const timeline = buildReplayTimeline(game);
const me = timeline.playerId;

/** ユーザーが選んだ迷いの結びつけ（迷い 1〜6 の順）。 */
const MARK_KEYS = ['k0h0e4', 'k1h0e12', 'k1h1e7', 'k1h1e10', 'k2h1e6', 'k2h1e14'];
const scenes = listReplayScenes(timeline, game.decisions, { markKeys: MARK_KEYS, includeAll: false });
const stopOf = (key: string): number => {
  const scene = scenes.find((item) => item.key === key);
  if (scene === undefined) throw new Error(key);
  return scene.step;
};

const END_BASE: KyokuEnd = { kind: 'draw', delta: 0, deltas: [0, 0, 0, 0], winners: [], ronFrom: null };

describe('文言', () => {
  it('巡目の言い方: 0 は配牌', () => {
    expect(turnLabel(0)).toBe('配牌');
    expect(turnLabel(1)).toBe('1巡目');
    expect(turnLabel(17)).toBe('17巡目');
  });

  it('局の名前の短い書き方（位置の帯の、狭いときの区間の名前）', () => {
    expect(kyokuShortLabel('東1局')).toBe('東1');
    expect(kyokuShortLabel('東2局1本場')).toBe('東2-1');
    expect(kyokuShortLabel('南4局12本場')).toBe('南4-12');
    expect(kyokuShortLabel('わからない')).toBe('わからない');
  });

  it('点の増減は、符号をそろえる（正は +、負は U+2212 のマイナス、0 は ±0）', () => {
    expect(formatSigned(1300)).toBe('+1,300');
    expect(formatSigned(-1300)).toBe('−1,300');
    expect(formatSigned(0)).toBe('±0');
    expect(formatSigned(-12000)).toBe('−12,000');
  });

  it('席の呼び名は、本人から見た位置（自分・下家・対面・上家）', () => {
    expect([0, 1, 2, 3].map((seat) => seatName(0, seat as Seat))).toEqual(['自分', '下家', '対面', '上家']);
    expect([0, 1, 2, 3].map((seat) => seatName(2, seat as Seat))).toEqual(['対面', '上家', '自分', '下家']);
  });

  it('「いまの一手」の文は、全 289 手で、種類ごとの形になる（空の文は無い）', () => {
    const who = '(自分|下家|対面|上家)';
    const forms: Record<string, RegExp> = {
      start_kyoku: new RegExp(`^[東南西北][1-4]局([0-9]+本場)?が始まりました（親は${who}）$`),
      tsumo: /^自分が .+ をツモりました$/,
      dahai: new RegExp(`^${who}が .+ を切りました(（ツモ切り）)?$`),
      reach: new RegExp(`^${who}がリーチを宣言しました$`),
      chi: new RegExp(`^${who}が ${who}の .+ をチーしました$`),
      pon: new RegExp(`^${who}が ${who}の .+ をポンしました$`),
      daiminkan: new RegExp(`^${who}が ${who}の .+ を大明槓しました$`),
      kakan: new RegExp(`^${who}が .+ を加槓しました$`),
      ankan: new RegExp(`^${who}が .+ を暗槓しました$`),
      hora: /^この局が終わりました$/,
      ryukyoku: /^流局しました$/,
    };
    const seen = new Set<string>();
    for (const step of timeline.steps) {
      const kyokuLabel = timeline.kyokus[step.kyokuPosition]!.label;
      const text = stepText(step, me, kyokuLabel);
      const type = step.event.type;
      const form = forms[type];
      expect(form, `想定していない event: ${type}`).toBeDefined();
      expect(text, `${kyokuLabel} 手${step.position + 1} ${type}`).toMatch(form!);
      seen.add(type);
    }
    // FX-4 には、ポン（迷い 4）とリーチと和了が含まれる
    for (const type of ['start_kyoku', 'tsumo', 'dahai', 'pon', 'reach', 'hora']) expect(seen.has(type), type).toBe(true);
  });

  it('局の最初の手は「東1局が始まりました（親は自分）」。ツモ切りには「（ツモ切り）」が付く', () => {
    expect(stepText(timeline.steps[0]!, me, '東1局')).toBe('東1局が始まりました（親は自分）');
    const tsumogiri = timeline.steps.find((step) => step.event.type === 'dahai' && step.event.tsumogiri);
    expect(tsumogiri).toBeDefined();
    expect(stepText(tsumogiri!, me, '東1局')).toMatch(/（ツモ切り）$/);
    const handCut = timeline.steps.find((step) => step.event.type === 'dahai' && !step.event.tsumogiri);
    expect(stepText(handCut!, me, '東1局')).not.toMatch(/ツモ切り/);
  });

  it('局の結果の 1 行（自分の和了・放銃・他家のツモ和了・他家のロン・流局）', () => {
    expect(resultText(END_BASE, 0)).toBe('流局');
    expect(resultText({ ...END_BASE, kind: 'win', winners: [0], ronFrom: null }, 0)).toBe('自分の和了（ツモ）');
    expect(resultText({ ...END_BASE, kind: 'win', winners: [0], ronFrom: 2 }, 0)).toBe('自分の和了（対面から）');
    expect(resultText({ ...END_BASE, kind: 'dealIn', winners: [3], ronFrom: 0 }, 0)).toBe('放銃: 上家のロン');
    expect(resultText({ ...END_BASE, kind: 'othersTsumo', winners: [1], ronFrom: null }, 0)).toBe('下家のツモ和了');
    expect(resultText({ ...END_BASE, kind: 'othersRon', winners: [1], ronFrom: 3 }, 0)).toBe('下家のロン（上家から）');
    expect(resultText({ ...END_BASE, kind: 'othersRon', winners: [1, 2], ronFrom: 3 }, 0)).toBe('下家・対面のロン（上家から）');
    // 本人が別の席のとき（席ではなく、本人からの位置で呼ぶ）
    expect(resultText({ ...END_BASE, kind: 'win', winners: [2], ronFrom: 0 }, 2)).toBe('自分の和了（対面から）');
    expect(resultText({ ...END_BASE, kind: 'othersTsumo', winners: [0], ronFrom: null }, 2)).toBe('対面のツモ和了');
  });

  it('FX-4 の各局の結果は、牌譜の結果と同じ（東2局1本場は、自分の和了（対面から）+1,300）', () => {
    const labels = timeline.kyokus.map((kyoku) => (kyoku.end === null ? '' : resultText(kyoku.end, me)));
    expect(labels).toHaveLength(5);
    expect(labels[2]).toBe('自分の和了（対面から）');
    expect(deltaItems(timeline.kyokus[2]!.end!, me).map((item) => item.text)).toEqual(['自分 +1,300', '下家 ±0', '対面 −1,300', '上家 ±0']);
    for (const kyoku of timeline.kyokus) {
      expect(kyoku.end).not.toBeNull();
      expect(kyoku.end!.deltas).toHaveLength(4);
      expect(kyoku.end!.deltas[me]).toBe(kyoku.end!.delta);
    }
  });

  it('点の増減は、自分から、下家・対面・上家の順。自分の行に印', () => {
    const end: KyokuEnd = { ...END_BASE, kind: 'othersRon', winners: [3], ronFrom: 1, deltas: [-1000, 8000, 0, -7000] };
    expect(deltaItems(end, 1)).toEqual([
      { name: '自分', text: '自分 +8,000', mine: true },
      { name: '下家', text: '下家 ±0', mine: false },
      { name: '対面', text: '対面 −7,000', mine: false },
      { name: '上家', text: '上家 −1,000', mine: false },
    ]);
  });

  it('悪手の名前は、確率と設定による区別を画面に出さない', () => {
    expect(mismatchName('big')).toBe('悪手');
    expect(mismatchName('other')).toBe('悪手');
  });

  it('場面の札: 迷いの番号（複数は「・」でつなぐ）と不一致の名前', () => {
    expect(sceneTags({ doubts: [], mismatch: null })).toEqual([]);
    expect(sceneTags({ doubts: [3], mismatch: null })).toEqual([{ kind: 'doubt', text: '迷い3' }]);
    expect(sceneTags({ doubts: [1, 2], mismatch: null })).toEqual([{ kind: 'doubt', text: '迷い1・2' }]);
    expect(sceneTags({ doubts: [2], mismatch: 'big' })).toEqual([
      { kind: 'doubt', text: '迷い2' },
      { kind: 'mis', text: '悪手' },
    ]);
    expect(sceneTags({ doubts: [], mismatch: 'other' })).toEqual([{ kind: 'mis', text: '悪手' }]);
  });

  it('場面の一覧の 2 行目: 種類と向聴数（0 以下は聴牌）', () => {
    expect(sceneSubText({ kind: 'discard', shanten: 2 }, '打牌')).toBe('打牌 · 2向聴');
    expect(sceneSubText({ kind: 'call', shanten: 0 }, '鳴き')).toBe('鳴き · 聴牌');
  });
});

describe('局の選択の数', () => {
  it('局ごとの迷いと悪手（迷い 2 は悪手でもあるので、両方に数える）', () => {
    const counts = timeline.kyokus.map((kyoku) => kyokuCounts(timeline, scenes, kyoku.position));
    // 迷い 2 は細かいミスでもある（実戦が AI の1位と違う）
    expect(counts).toEqual(['迷い1', '迷い1 · 細かいミス1 · 悪手1', '迷い2 · 悪手2', '', '迷い2 · 悪手2']);
  });

  it('場面が無いときは、どの局も空', () => {
    expect(timeline.kyokus.map((kyoku) => kyokuCounts(timeline, [], kyoku.position))).toEqual(['', '', '', '', '']);
  });
});

describe('縦に並べる配置の、卓の大きさの切り替えの高さ', () => {
  it('河の段の数と、リーチ宣言牌の有無と、他家の手牌の帯（対面の上の 1 段。R16-7）で決まる（式は quiz.css の --kwy・--cwy と同じ）', () => {
    expect(compactBelowHeight(2, false)).toBe(1016);
    expect(compactBelowHeight(2, true)).toBe(1028);
    expect(compactBelowHeight(3, false)).toBe(1114);
    expect(compactBelowHeight(3, true)).toBe(1126);
    expect(compactBelowHeight(4, false)).toBe(1212);
    expect(compactBelowHeight(4, true)).toBe(1224);
  });

  it('読みの数の帯を取っておく画面は、その帯の分（22px）だけ、高い窓が要る。取っておかなければ、変わらない（F23）', () => {
    expect(READS_BAND_PX).toBe(22);
    expect(compactBelowHeight(3, false, READS_BAND_PX)).toBe(compactBelowHeight(3, false) + 22);
    expect(compactBelowHeight(2, true, READS_BAND_PX)).toBe(compactBelowHeight(2, true) + 22);
    expect(compactBelowHeight(3, false, 0)).toBe(compactBelowHeight(3, false));
  });

  it('段が増えるほど高く、卓の外の高さより必ず高い', () => {
    for (const riichi of [false, true]) {
      let previous = compactBelowHeight(2, riichi);
      expect(previous).toBeGreaterThan(TABLE_CHROME_PX);
      for (const rows of [3, 4, 5]) {
        const height = compactBelowHeight(rows, riichi);
        expect(height).toBeGreaterThan(previous);
        previous = height;
      }
    }
  });
});

describe('F25 操作の段の見出し', () => {
  const step = (junme: number, honba: number, kyotaku: number, tilesLeft: number) =>
    ({ junme, board: { honba, kyotaku, tilesLeft } }) as Parameters<typeof barTitle>[1];

  it('局の名前と巡目は太字の側（本場は付けない）、本場・残り枚数は静かな側', () => {
    expect(barTitle('東4局', step(18, 0, 0, 1))).toEqual({ main: '東4局 18巡目', sub: '0本場・残り1枚' });
    expect(barTitle('東2局1本場', step(6, 1, 0, 59))).toEqual({ main: '東2局 6巡目', sub: '1本場・残り59枚' });
    expect(barTitle('南4局12本場', step(1, 12, 0, 70))).toEqual({ main: '南4局 1巡目', sub: '12本場・残り70枚' });
  });

  it('配牌は「配牌」。供託があれば、本場のあとに出す', () => {
    expect(barTitle('東1局', step(0, 0, 0, 70))).toEqual({ main: '東1局 配牌', sub: '0本場・残り70枚' });
    expect(barTitle('東3局2本場', step(9, 2, 2, 30))).toEqual({ main: '東3局 9巡目', sub: '2本場・供託2・残り30枚' });
  });

  it('FX-4 の実際の半荘: すべての手で、見出しの局の名前は「局」で終わり、局の名前の本場の数は盤面の本場と同じ', () => {
    for (const item of timeline.steps) {
      const label = timeline.kyokus[item.kyokuPosition]!.label;
      const { main, sub } = barTitle(label, item);
      expect(main).toMatch(/^[東南西北][1-4]局 (配牌|\d+巡目)$/);
      expect(sub.startsWith(`${item.board.honba}本場`)).toBe(true);
      expect(sub.endsWith(`残り${item.board.tilesLeft}枚`)).toBe(true);
      const honba = /(\d+)本場$/.exec(label);
      expect(honba === null ? 0 : Number(honba[1])).toBe(item.board.honba);
    }
  });
});

describe('行き先', () => {
  const stops = replayStops(timeline, scenes);

  it('迷い・不一致・自分の判断の手の通し番号（昇順）', () => {
    expect(stops.doubts).toEqual(MARK_KEYS.map(stopOf));
    expect(stops.mismatches).toEqual(['k1h0e12', 'k1h1e6', 'k1h1e9', 'k2h1e2', 'k2h1e16'].map(stopOf));
    for (const list of [stops.doubts, stops.mismatches, stops.decisions]) {
      expect([...list].sort((a, b) => a - b)).toEqual(list);
    }
    expect(stops.decisions.length).toBeGreaterThan(stops.doubts.length);
  });

  it('最初の手: 戻る先は無く、進む先と局の終わりと次の局がある。迷い 6・不一致 5 が先にある', () => {
    const nav = replayNav(timeline, stops, 0);
    expect(nav.step_back).toBeNull();
    expect(nav.step_forward).toBe(1);
    expect(nav.prev_decision).toBeNull();
    expect(nav.prev_doubt).toBeNull();
    expect(nav.prev_mismatch).toBeNull();
    expect(nav.prev_kyoku).toBeNull();
    expect(nav.prev_turn).toBeNull();
    expect(nav.kyoku_start).toBeNull();
    expect(nav.kyoku_end).toBe(timeline.kyokus[0]!.last);
    // 次の局は、次の局の最初の自分の判断の手（E-67）
    expect(nav.next_kyoku).toBe(kyokuEntryStep(timeline, 1));
    expect(timeline.steps[nav.next_kyoku!]!.decision).not.toBeNull();
    expect(nav.next_doubt).toBe(stops.doubts[0]);
    expect(nav.next_mismatch).toBe(stops.mismatches[0]);
    expect(nav.doubtsAhead).toBe(6);
    expect(nav.mismatchesAhead).toBe(5);
  });

  it('最後の手: 進む先・次の局・局の終わり・先の迷いは無い', () => {
    const last = timeline.steps.length - 1;
    const nav = replayNav(timeline, stops, last);
    expect(nav.step_forward).toBeNull();
    expect(nav.step_back).toBe(last - 1);
    expect(nav.next_kyoku).toBeNull();
    expect(nav.next_turn).toBeNull();
    expect(nav.kyoku_end).toBeNull();
    expect(nav.next_doubt).toBeNull();
    expect(nav.next_mismatch).toBeNull();
    expect(nav.doubtsAhead).toBe(0);
    expect(nav.mismatchesAhead).toBe(0);
    expect(nav.kyoku_start).toBe(timeline.kyokus[4]!.first);
  });

  it('E-67 前の局・次の局は、その局の最初の自分の判断の手。前の巡目・次の巡目（キーだけ）は、これまでどおり巡目の最初の手', () => {
    for (const item of timeline.steps) {
      const nav = replayNav(timeline, stops, item.index);
      if (nav.next_kyoku !== null) expect(nav.next_kyoku).toBe(kyokuEntryStep(timeline, item.kyokuPosition + 1));
      if (nav.prev_kyoku !== null) expect(nav.prev_kyoku).toBe(kyokuEntryStep(timeline, item.kyokuPosition - 1));
    }
    // 巡目の移動は、前の自分の判断・次の自分の判断とは別の行き先（巡目の最初の手。自分のツモの前の手など）
    const kyoku = timeline.kyokus[2]!;
    const turn3 = kyoku.turnFirst.get(3)!;
    const nav = replayNav(timeline, stops, turn3 + 2);
    expect(nav.prev_turn).toBe(turn3);
    expect(nav.next_turn).toBe(kyoku.turnFirst.get(4));
    // 局の最後の手から次の巡目は、次の局の頭（配牌）
    expect(replayNav(timeline, stops, kyoku.last).next_turn).toBe(timeline.kyokus[3]!.first);
    // 局の最後の手から次の判断は、次の局の最初の自分の判断（局をまたぐ）
    expect(replayNav(timeline, stops, timeline.kyokus[0]!.last).next_decision).toBe(kyokuEntryStep(timeline, 1));
  });

  it('場面の上（迷い 2。悪手でもある）: 前後の迷い・不一致は、自分より前・後だけ。先の数は自分を含まない', () => {
    const g = stopOf('k1h0e12');
    const nav = replayNav(timeline, stops, g);
    expect(nav.prev_doubt).toBe(stopOf('k0h0e4'));
    expect(nav.next_doubt).toBe(stopOf('k1h1e7'));
    expect(nav.prev_mismatch).toBeNull();
    expect(nav.next_mismatch).toBe(stopOf('k1h1e6'));
    expect(nav.doubtsAhead).toBe(4);
    expect(nav.mismatchesAhead).toBe(4);
  });

  it('全 289 手で、行き先は、いまの手より前・後の正しい側にあり、同じ局の中や隣の局に収まる', () => {
    expect(timeline.steps).toHaveLength(289);
    for (const step of timeline.steps) {
      const g = step.index;
      const nav = replayNav(timeline, stops, g);
      const kyoku = timeline.kyokus[step.kyokuPosition]!;
      const before = [nav.step_back, nav.prev_decision, nav.prev_doubt, nav.prev_mismatch, nav.prev_turn];
      const after = [nav.step_forward, nav.next_decision, nav.next_doubt, nav.next_mismatch, nav.next_turn];
      for (const target of before) if (target !== null) expect(target, `手 ${g}`).toBeLessThan(g);
      for (const target of after) if (target !== null) expect(target, `手 ${g}`).toBeGreaterThan(g);
      expect(nav.step_back).toBe(g === 0 ? null : g - 1);
      expect(nav.step_forward).toBe(g === timeline.steps.length - 1 ? null : g + 1);
      if (nav.kyoku_start !== null) expect(nav.kyoku_start).toBe(kyoku.first);
      if (nav.kyoku_end !== null) expect(nav.kyoku_end).toBe(kyoku.last);
      expect(nav.kyoku_start === null).toBe(g === kyoku.first);
      expect(nav.kyoku_end === null).toBe(g === kyoku.last);
      if (nav.next_kyoku !== null) expect(timeline.steps[nav.next_kyoku]!.kyokuPosition).toBe(step.kyokuPosition + 1);
      if (nav.prev_kyoku !== null) expect(timeline.steps[nav.prev_kyoku]!.kyokuPosition).toBe(step.kyokuPosition - 1);
      expect(nav.doubtsAhead).toBe(stops.doubts.filter((target) => target > g).length);
      expect(nav.mismatchesAhead).toBe(stops.mismatches.filter((target) => target > g).length);
    }
  });
});

describe('F16・F17 解決した場面・細かいミス（場面の札・局の選択の数・行き先）', () => {
  const resolvedKeys = (...keys: string[]) => new Set(keys);
  const scenesWith = (resolved: ReadonlySet<string>) =>
    listReplayScenes(timeline, game.decisions, { markKeys: MARK_KEYS, includeAll: false, resolvedKeys: resolved });

  it('場面の札は、迷い → 細かいミス → 悪手の順', () => {
    expect(sceneTags({ doubts: [2], mismatch: 'big', fineMiss: true })).toEqual([
      { kind: 'doubt', text: '迷い2' },
      { kind: 'doubt', text: '細かいミス' },
      { kind: 'mis', text: '悪手' },
    ]);
    expect(sceneTags({ doubts: [3], mismatch: null, fineMiss: false })).toEqual([{ kind: 'doubt', text: '迷い3' }]);
  });

  it('場面: 細かいミスは迷い 2 だけで、初めは解決していない', () => {
    expect(scenes.filter((scene) => scene.fineMiss).map((scene) => scene.key)).toEqual(['k1h0e12']);
    expect(scenes.every((scene) => !scene.resolved)).toBe(true);
  });

  it('局の選択の数: 解決した場面は、数から除いて「解決 N」に回す', () => {
    const resolved = scenesWith(resolvedKeys('k1h0e12', 'k1h1e6'));
    const after = timeline.kyokus.map((kyoku) => kyokuCounts(timeline, resolved, kyoku.position));
    // 東2局（位置 1）: 迷い 2 を解決 → 迷い 0・細かいミス 0。不一致 1（迷い 2 は不一致でもあった）も除かれ、解決 1
    expect(after[1]).not.toContain('迷い');
    expect(after[1]).not.toContain('細かいミス');
    expect(after[1]).toContain('解決1');
    // 東2局1本場（位置 2）: 悪手 k1h1e6 を解決
    expect(after[2]).toContain('解決1');
    expect(after[0]).not.toContain('解決');
  });

  it('止まる場所: 解決した場面は、迷い・悪手のどちらにも入れない。場面の一覧には残る', () => {
    const resolved = scenesWith(resolvedKeys('k1h0e12', 'k1h1e7', 'k2h1e16'));
    expect(resolved.filter((scene) => scene.resolved).map((scene) => scene.key)).toEqual(['k1h0e12', 'k1h1e7', 'k2h1e16']);
    const stops = replayStops(timeline, resolved);
    expect(stops.doubts).toEqual(['k0h0e4', 'k1h1e10', 'k2h1e6', 'k2h1e14'].map(stopOf));
    expect(stops.mismatches).toEqual(['k1h1e6', 'k1h1e9', 'k2h1e2'].map(stopOf));
    for (const scene of resolved.filter((item) => item.resolved)) {
      expect(stops.doubts).not.toContain(scene.step);
      expect(stops.mismatches).not.toContain(scene.step);
    }
  });

  it('「細かいミスだけ」では迷いの止まる場所だけが変わり、悪手は変わらない', () => {
    const all = replayStops(timeline, scenes);
    const only = replayStops(timeline, scenes, { fineMissOnly: true });
    expect(all.doubts).toHaveLength(6);
    expect(only.doubts).toEqual([stopOf('k1h0e12')]);
    expect(only.mismatches).toEqual(all.mismatches);
    // 解決した細かいミスは、「細かいミスだけ」でも止まらない
    const resolved = scenesWith(resolvedKeys('k1h0e12'));
    expect(replayStops(timeline, resolved, { fineMissOnly: true }).doubts).toEqual([]);
  });

  it('行き先と数は、解決した場面を数えない。いまが解決した場面の上でも前後へ動ける', () => {
    const resolved = scenesWith(resolvedKeys('k1h0e12'));
    const stops = replayStops(timeline, resolved, {});
    const g = stopOf('k1h0e12');
    const nav = replayNav(timeline, stops, g);
    // 迷い 2 を解決した: 迷いは 5 か所。いまの場面は止まる場所ではないので、前は迷い 1、次は迷い 3
    expect(nav.doubtTotal).toBe(5);
    expect(nav.prev_doubt).toBe(stopOf('k0h0e4'));
    expect(nav.next_doubt).toBe(stopOf('k1h1e7'));
    expect(nav.doubtsAhead).toBe(4);
    // 悪手は、迷い 2 でもある k1h0e12 を除いた 4 か所
    expect(nav.mismatchTotal).toBe(4);
    expect(nav.mismatchesAhead).toBe(4);
    expect(nav.prev_mismatch).toBeNull();
  });
});


