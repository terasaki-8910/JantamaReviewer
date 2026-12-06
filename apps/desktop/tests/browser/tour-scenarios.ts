/**
 * 画面の見て回り（tour.browser.test.ts）が使う、見本のデータ（試験のデータで、画面の部品ではない）。
 * 新しいデータの形は作らず、既存の試験の固定データ（週の集計の見本・FX-4・FX-1・読みの見本）を組み合わせる。
 * 試験の「いま」は 2026 年 10 月 9 日（金）22:00（週の集計の見本と同じ）。
 */
import { buildReplayTimeline, importReportText } from '@jantama/engine';

import type { SessionRecord } from '../../src/api/types';
import { defaultReplayKeys } from '../../src/main/replay/keys';
import { fx4EpsilonText } from '../epsilon-fixtures';
import { REPORT_TEXTS, folderName, local, seedSession } from '../fake-sessions';
import { answerRow } from '../fake-study';
import { COPIED_LINK, FX4_TEXT, fx4Ocr, fx4Session } from '../import-fixtures';
import { fx4Reads } from '../reads-fixtures';
import { TINY_PNG, type ImportScenario, type Scenario } from './harness';
import type { ReadsMockOptions } from './reads-mock';
import { NOW, scenario as weekScenario } from './week-fixtures';

export { NOW };

/** 今日の日付（出題の組・解き直しの期限の基準）。 */
export const TODAY = '2026-10-09';

/** FX-4 の半荘の名前（週の集計の見本と同じ。10 月 9 日 19:09）。 */
export const FX4_ID = folderName(local(2026, 10, 9, 19, 9));

/** ユーザーが選んだ迷いの結びつけ。迷い 1〜6 が、すべて半荘を通して見る画面の場面になる（replay.browser.test.ts と同じ）。 */
const USER_LINKS = { '1': 'k0h0e4', '2': 'k1h0e12', '3': 'k1h1e7', '4': 'k1h1e10', '5': 'k2h1e6', '6': 'k2h1e14' };

/**
 * 今日の出題の組（FX-4）。1 行目は、他家のリーチ中の聴牌の打牌（答え合わせのタブが「受け入れ・役」「待ちと打点」「守備」の 3 つ出る場面）、
 * 3 行目は、迷い 1（長いメモを書く場面）、5 行目（迷い 4。鳴き）は、答え済み。通して見る画面で最初に飛ぶ悪手・迷いの場面は、答え済みにしない。
 */
const DAILY_KEYS = ['k0h0e15', 'k1h0e12', 'k0h0e4', 'k1h1e7', 'k1h1e10'];

const baseState = { status: 'idle', session_id: null, mark_count: 0, ratings: [], next_hand: 1, can_undo: false, error: null };

const baseSettings = {
  trigger: { kind: 'mouse_x1' },
  orientation: 'vertical',
  widget_position: null,
  sound: true,
  doubt_only: false,
  capture_keywords: ['雀魂', 'Mahjong Soul'],
  data_dir: 'C:\\Users\\someone\\JantamaReviewerData',
  daily_count: 5,
  highlight_dora: false,
  show_all_mismatches: false,
  replay_keys: defaultReplayKeys(),
};

/** 設定のページに出す、ボタンの登録・テスト・補助プログラムの状態（補助プログラムは未設定）。 */
const inputStatus = {
  registering: false,
  probe_ms: null,
  hook: 'in_process',
  helper: { installed: false, running: false, busy: null, error: null },
  message: null,
};

/** 迷いごとに違う絵（番号つきの 16:9 の SVG）。画像の読み込みの代わりに、枠の中の見え方が分かるようにする。 */
function pictures(): Record<string, string> {
  const by: Record<string, string> = {};
  for (let n = 1; n <= 6; n += 1) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#1b2a4a"/><text x="640" y="400" font-size="240" text-anchor="middle" fill="#ffffff">${n}</text></svg>`;
    by[`marks\\m${n}.png`] = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }
  return by;
}

/** 長い文（メモの欄の上限の 40 文字・80 文字にほぼ届く長さ）。欄は 1 行の入力欄で、上限を超える文は入らない。 */
export const LONG_CANDIDATES = '四萬切り・六筒切り・發切り・白切り・中切り・北切り・東切り・南切り・西切り';
export const LONG_REASON = '親番で点差が開いているので、形を崩さず受け入れを広く取りたい。ドラ表示牌が見えていて、押すか引くかを決めきれなかった。局の流れも気になった。';

/** 豊富な場面: 取り込み済みの 8 半荘・10 週ぶんの答え・週の成績と重点・今日の組・読み（FX-4）。 */
export function richScenario(): Scenario {
  const base = weekScenario({ imported: true });
  const sessions = (base.sessions as SessionRecord[]).map((session) =>
    session.id === FX4_ID
      ? {
          ...session,
          links: { ...session.links, marks: USER_LINKS },
          maka: { kyokus: { k0h0: 'C-', k1h0: 'S', k2h0: 'A' }, hanchan: 'A+' },
          naga: { url: 'https://naga.dmv.nico/htmls/report_viewer.html?report_id=0123abcd', saved_ms: 1_760_000_000_000 },
        }
      : session,
  );
  // 結果を取り込む前の半荘（迷いマークだけ）も 1 つ並べる
  sessions.push(seedSession(local(2026, 10, 2, 22, 5), { marks: 2, ratings: 3 }).session);
  // 解き直しの期限は、3 つに 1 つを今日に、残りは先の日にする（解き直しの一覧が、全部今日にならないように）
  const answers = (base.answers as Array<{ due_date: string }>).map((row, index) => ({
    ...row,
    due_date: index % 3 === 0 ? TODAY : index % 3 === 1 ? '2026-10-12' : '2026-10-15',
  }));
  // 今日の組の 5 行目（迷い 4）は、今日の夜に答え済み
  answers.push(
    answerRow({
      id: 1000,
      session_id: FX4_ID,
      decision_key: 'k1h1e10',
      mode: 'quiz',
      answered_at: local(2026, 10, 9, 21, 30),
      correct: false,
      due_date: '2026-10-10',
    }) as { due_date: string },
  );
  return {
    ...base,
    settings: baseSettings,
    inputStatus,
    sessions,
    thumbBy: pictures(),
    answers,
    dailySets: { [TODAY]: DAILY_KEYS.map((decision_key) => ({ session_id: FX4_ID, decision_key })) },
  };
}

/**
 * Epsilon（F26）の見本: 豊富な場面に、Epsilon の解析エンジン（使える）と、FX-4 の本物の結果（`withResult`）を足す。
 * 結果が無いときは、エンジンは使えて、自動も入のまま（半荘のページの帯に、「解析する」が出る）。Epsilon の場面（17）だけが使う
 * （ほかの場面は、今までの見た目を撮り続けるため、Epsilon を足さない）。
 */
export function epsilonScenario(withResult = true): Scenario {
  return {
    ...richScenario(),
    epsilon: {
      results: withResult ? { [FX4_ID]: { fileName: 'epsilon-prism@v760.json.gz', text: fx4EpsilonText() } } : {},
      status: {
        available: true,
        engineDir: 'C:\\Users\\someone\\AppData\\Local\\Programs\\Epsilon AI Reviewer\\resources\\engine',
        source: 'installed',
        model: { id: 'epsilon-prism', revision: 'v760', displayName: 'Epsilon-Prism', version: 'v760' },
        reason: null,
        auto: true,
      },
    },
  };
}

/** 読み（F23）の見本: FX-4 の本物の読み。入（読みを出す）。 */
export function richReads(visible = true): ReadsMockOptions {
  return { visible, reads: JSON.stringify(fx4Reads()) };
}

/** 初めて開いたとき: 半荘も答えも無い。 */
export function firstLaunchScenario(): Scenario {
  return { ...richScenario(), sessions: [], reports: {}, answers: [], weeks: [], dailySets: {} };
}

/** 記録した半荘はあるが、結果を取り込んでいない（出す問題も、解き直しも、ログも空）。 */
export function noStudyScenario(): Scenario {
  const sessions = [
    seedSession(local(2026, 10, 9, 19, 9), { marks: 3, ratings: 4 }).session,
    seedSession(local(2026, 10, 8, 21, 0), { marks: 2, ratings: 2 }).session,
  ];
  return { ...richScenario(), sessions, reports: {}, answers: [], weeks: [], dailySets: {} };
}

/** 取り込みのページの見本: 結果を取り込む前の FX-4 が 1 つ。`importing` で、クリップボードと結果の答えを替える。 */
export function importScenario(importing: ImportScenario): Scenario {
  return {
    ...noStudyScenario(),
    sessions: [fx4Session('20261009-190953', local(2026, 10, 9, 19, 9))],
    importing,
  };
}

export const COPIED = { clipboard: COPIED_LINK } satisfies ImportScenario;
export const IMPORT_DONE = { clipboard: COPIED_LINK, reportText: FX4_TEXT, ocr: fx4Ocr() } satisfies ImportScenario;
export const NO_LINK = { clipboard: null } satisfies ImportScenario;

/** FX-4 の読みで、上家がリーチ中に自分が打つ場面（牌譜の位置 88）の、通して見る画面の手の番号。 */
export function riichiStep(): number {
  const imported = importReportText(REPORT_TEXTS.fx4);
  if (!imported.ok) throw new Error('FX-4 を読めません');
  const step = buildReplayTimeline(imported.value).steps.find((item) => item.eventIndex === 88);
  if (step === undefined) throw new Error('牌譜の位置 88 の手が見つかりません');
  return step.index;
}

/** ウィジェット（別の窓）の場面。`state` は記録の状態。 */
export function widgetScenario(
  state: unknown,
  options: { orientation?: 'vertical' | 'horizontal'; doubtOnly?: boolean } = {},
): Scenario {
  return {
    label: 'widget',
    state,
    settings: { ...baseSettings, orientation: options.orientation ?? 'vertical', doubt_only: options.doubtOnly === true },
    inputStatus,
    sessions: [],
    thumb: TINY_PNG,
  };
}

export const RECORDING_STATE = {
  status: 'recording',
  session_id: '20261009-161200',
  mark_count: 2,
  ratings: ['good', 'fair', 'good', 'good'],
  next_hand: 5,
  can_undo: true,
  error: null,
};

export const ERROR_STATE = { ...baseState, status: 'error', error: '保存先がリポジトリの中です' };

export const IDLE_STATE = baseState;
