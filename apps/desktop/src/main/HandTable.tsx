import { gradeBoundTexts, percentOf, type Grade, type MakaAgreement, type MortalReport } from '@jantama/engine';
import { Fragment, useId, useState, type MouseEvent, type ReactNode } from 'react';

import type { Rating, SelfRatingValue } from '../api/types';
import { RATING_GLYPH, RatingShape } from '../shared/RatingShape';
import { DISPLAY_GRADES, GradeBadge } from './GradeBadge';
import type { HandRow, HandTableData } from './handRows';
import { Icon } from './Icon';
import { InfoTip } from './InfoTip';
import type { MarkChip } from './markChips';
import { KyokuResult } from './KyokuResult';
import { MenuSelect } from './MenuSelect';

/**
 * 局の評価の表（F10）。1 行 = 取り込んだ結果の 1 局: 局・結果・点・自分の〇△✕・AI 基準・MAKA。最後に半荘全体の行。
 * - 自分: ふだんは形だけ。押すと、〇・△・✕・なしのメニュー。付けていない局は、点線の「付ける」。
 *   AI 基準と大きく食い違う局には、小さな旗（規則はエンジンの `disagreesWithGrade`）
 * - AI 基準: 局の Rating から決まった区切り（E-60）で決めた段階と、その Rating。候補・確率・順位は出さない（SPEC F3）
 * - MAKA: 任意。入れていなければ点線の「入力」。押すと、14 段階（と「なし」）のメニュー
 * - 迷い（札が 1 つでもあるときだけ出る列。R11-9、U-27）: その局の迷いを、「迷い1 5巡目 打6s」の札で並べる。札を押すと、その迷いのカードへ移る（`onJumpToMark`）。
 *   選んだ（チェックつき）・推定（枠だけ）・巡目は未定（点線）は、形でも見分けられる。幅が狭いときは、局ごとのかたまりに「迷い」の行が付く
 * 行のどこを押しても、その局の結果の手が、行の下に開く・閉じる（F14、U-36、U-67。表の形はそのまま。開かないかぎり増えない）。
 *   行の中のボタン・メニュー（〇△✕・MAKA・迷いの札・局の名前）を押したときは開閉しない。キーボードでは、行の頭の矢印のボタンで開閉する。
 *   局の名前は、通して見る画面のその局の最初の自分の判断へ飛ぶボタン（U-67。`onOpenKyoku`。その局に判断が無ければ、ただの文字）。
 *   和了の局は和了者・手牌・役・符・点数、放銃した局は相手の手牌と待ち、流局は 4 人の手牌（`KyokuResult`）。自分の向聴数の推移の折れ線（`MyShantenTrack`。F14、E-41）は、その下に差し込む（`detailBelow`）
 * 表の下: 旗の説明・当てはまらなかった評価の数・段階の区切りと MAKA の評価の一致の 1 行（U-31。区切りの表は説明のアイコン）。
 * 付け直す・入れるたびに保存し、取り消せる（`onSelfRating`・`onMaka`）。
 * 迷いだけを記録する設定が入のとき（`showSelf` が false。F0、U-46）は、〇△✕ を使う部品を出さない: 「自分」の列（付け直しも）・食い違いの旗・
 *   旗の説明・当てはまらなかった評価の数。AI 基準と MAKA の列、迷いの札は、そのまま出す。記録は消さず、切れば元どおり出る
 */

/**
 * 迷いの札の説明（札が出ているときだけ）。本文には出さず、表の見出し「局の評価」のそばの説明のアイコン（InfoTip。U-25）に出す。
 * 見出しは呼ぶ側（SessionPage）にあるので、アイコンもそこに置き、ここは文と id（表の説明として読み上げる）を持つ。
 */
export const MARK_CHIPS_HINT =
  '迷いの札を押すと、その迷いのカードへ移ります。点線の札は巡目が未定、チェックの付いた札は選んだもの、ほかは推定です。';
export const MARK_CHIPS_HINT_ID = 'marks-chips-hint';

const SELF_OPTIONS: ReadonlyArray<{ value: SelfRatingValue; label: string }> = [
  { value: 'good', label: RATING_GLYPH.good },
  { value: 'fair', label: RATING_GLYPH.fair },
  { value: 'bad', label: RATING_GLYPH.bad },
  { value: 'none', label: 'なし' },
];

interface HandTableProps {
  table: HandTableData;
  /** 自分の〇△✕を付け直した（`none` は「評価なし」）。 */
  onSelfRating: (row: HandRow, value: SelfRatingValue) => void;
  /** MAKA の評価を入れた・消した（`row` が無いときは半荘全体）。`undefined` は、消した。 */
  onMaka: (row: HandRow | null, grade: Grade | undefined) => void;
  /** 局ごとの迷いの札（局の添字 → 札）。渡さない・札が 1 つも無いときは、「迷い」の列を出さない。 */
  chips?: ReadonlyMap<number, readonly MarkChip[]>;
  /** 札を押した（迷いの記録の番号。そのカードへ移る）。 */
  onJumpToMark?: (markId: number) => void;
  /** 段階の区切りと MAKA の評価の一致。渡すと、表の下に一致の 1 行を出す（U-31）。 */
  agreement?: MakaAgreement;
  /** 取り込んだ結果。渡すと、局の名前を押して、局の結果の手を開ける（F14）。 */
  report?: MortalReport;
  /** 開いた行の、局の結果の手の下に差し込むもの（自分の向聴数の推移の折れ線）。 */
  detailBelow?: (row: HandRow) => ReactNode;
  /** 自分の〇△✕の列（付け直し・旗・説明・当てはまらなかった評価の数）を出すか。迷いだけの設定が入のときは false。既定は出す。 */
  showSelf?: boolean;
  /**
   * 局の名前を押して、通して見る画面のその局へ飛ぶ（U-67）。`canOpenKyoku` が真の行だけ、局の名前がボタンになる。
   * 渡さなければ、局の名前はただの文字。
   */
  onOpenKyoku?: (row: HandRow) => void;
  canOpenKyoku?: (row: HandRow) => boolean;
}

/** 行の頭の矢印のボタンの読み上げの説明。 */
const OPEN_ROW_HINT = '行を押すと、その局の結果の手が、行の下に開きます。';

/** 行を押したとき、開閉しない要素（行の中のボタン・メニューなど。押した要素か、その祖先がこれに当たれば開閉しない）。 */
const INNER_CONTROLS = 'button, a, input, select, textarea, label, [role="menu"], [role="menuitem"], [role="menuitemradio"], [role="dialog"], [role="tooltip"]';

export function HandTable({
  table,
  onSelfRating,
  onMaka,
  chips,
  onJumpToMark,
  agreement,
  report,
  detailBelow,
  showSelf = true,
  onOpenKyoku,
  canOpenKyoku,
}: HandTableProps) {
  const { rows, hanchan } = table;
  const withChips = chips !== undefined && chips.size > 0;
  // 列の数（行を開いたときの、結果の手の欄の幅）。自分の列を出さないときは 1 つ減る
  const columns = (withChips ? 7 : 6) - (showSelf ? 0 : 1);
  const wrapClass = ['tbl-wrap', withChips && 'with-marks', !showSelf && 'no-self'].filter(Boolean).join(' ');
  const hintId = useId();
  const baseId = useId();
  // 開いている行（局の添字）。いくつでも開ける
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
  const toggle = (position: number) =>
    setOpened((current) => {
      const next = new Set(current);
      if (!next.delete(position)) next.add(position);
      return next;
    });
  // 行を押したとき: 行の中のボタン・メニューを押したとき、文字を選んだときは開閉しない
  const onRowClick = (event: MouseEvent<HTMLTableRowElement>, position: number) => {
    const target = event.target;
    if (target instanceof Element && target.closest(INNER_CONTROLS) !== null) return;
    const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (selection !== null && selection.toString() !== '') return;
    toggle(position);
  };
  return (
    <>
      <div className={wrapClass}>
        {report !== undefined && (
          <p className="sr-only" id={hintId}>
            {OPEN_ROW_HINT}
          </p>
        )}
        <table className="tbl" aria-describedby={withChips ? MARK_CHIPS_HINT_ID : undefined}>
          <caption className="sr-only">局の評価</caption>
          <thead>
            <tr>
              <th scope="col">局</th>
              <th scope="col">結果</th>
              <th scope="col" className="num">
                点
              </th>
              {showSelf && <th scope="col">自分</th>}
              <th scope="col">AI 基準</th>
              <th scope="col">MAKA</th>
              {withChips && <th scope="col">迷い</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const open = report !== undefined && opened.has(row.position);
              const detailId = `${baseId}-detail-${row.position}`;
              return (
                <Fragment key={row.key}>
                  {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- 行を押すのはマウスの近道。キーボードでは、行の頭の矢印のボタンで同じことができる */}
                  <tr
                    className={report === undefined ? undefined : 'hx-row'}
                    onClick={report === undefined ? undefined : (event) => onRowClick(event, row.position)}
                  >
                    <th scope="row" aria-label={row.label}>
                      {report === undefined ? (
                        <KyokuName row={row} onOpenKyoku={onOpenKyoku} canOpenKyoku={canOpenKyoku} />
                      ) : (
                        <span className="hx-head">
                          <button
                            type="button"
                            className="hx-open"
                            aria-label={`${row.label}の結果の手`}
                            aria-expanded={open}
                            aria-controls={open ? detailId : undefined}
                            aria-describedby={hintId}
                            onClick={() => toggle(row.position)}
                          >
                            <Icon name="chevronRight" className="hx-chev" />
                          </button>
                          <KyokuName row={row} onOpenKyoku={onOpenKyoku} canOpenKyoku={canOpenKyoku} />
                        </span>
                      )}
                    </th>
                    <td>{row.resultText}</td>
                    <td className="num">{row.deltaText}</td>
                    {showSelf && (
                      <td data-label="自分">
                        <SelfCell row={row} onSelfRating={onSelfRating} />
                      </td>
                    )}
                    <td data-label="AI 基準">
                      <AiCell grade={row.grade} ratingText={row.ratingText} />
                    </td>
                    <td data-label="MAKA">
                      <MakaCell label={row.label} value={row.maka} onChange={(grade) => onMaka(row, grade)} />
                    </td>
                    {withChips && (
                      <td className="marks-cell" data-label="迷い">
                        <KyokuChips chips={chips.get(row.position) ?? []} onJump={onJumpToMark} />
                      </td>
                    )}
                  </tr>
                  {open && (
                    <tr className="hx-exp" id={detailId}>
                      <td className="hx-cell" colSpan={columns}>
                        <div className="hx-grid one">
                          <KyokuResult report={report} position={row.position} />
                          {detailBelow?.(row)}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">半荘全体</th>
              <td />
              <td />
              {showSelf && <td />}
              <td data-label="AI 基準">
                <AiCell grade={hanchan.grade} ratingText={hanchan.ratingText} />
              </td>
              <td data-label="MAKA">
                <MakaCell label="半荘全体" value={hanchan.maka} onChange={(grade) => onMaka(null, grade)} />
              </td>
              {withChips && <td className="marks-cell" />}
            </tr>
          </tfoot>
        </table>
      </div>
      {showSelf && table.flaggedCount > 0 && (
        <p className="tbl-note">
          <span className="flag" aria-hidden="true">
            <Icon name="flag" />
          </span>
          結果が悪かった局を低く付けていないか
        </p>
      )}
      {showSelf && table.unplacedRatings > 0 && (
        <p className="tbl-note">
          ウィジェットで付けた評価のうち、{table.unplacedRatings}件は、どの局にも当てはまりませんでした
        </p>
      )}
      {agreement !== undefined && <AgreementLine agreement={agreement} />}
    </>
  );
}

/** 割合の言い方: 「34%」。確かめられない（半荘が 1 つだけなど）ときは「—」。 */
function percentText(ratio: number | null): string {
  const percent = percentOf(ratio);
  return percent === null ? '—' : `${percent}%`;
}

/** 段階の区切りの説明（説明のアイコンの文）。 */
export const GRADE_BOUNDS_HINT = `AI 基準の段階は、Rating（画面と同じ小数 1 桁）を、次の区切りで決めます（下限を含みます）: ${gradeBoundTexts().join('、')}。MAKA の評価を入れても、区切りは変わりません。`;

/**
 * 段階の区切りと MAKA の評価の一致の 1 行（U-31、R11-13。2026-11-03 から区切りは決まった表）。比べた局数（基礎の 67 局と、入れた評価）と、
 * 区切りの段階が MAKA の評価と「ぴったり」「±1段階以内」だった割合。MAKA の評価を入れると、その局も比べて数え直す。
 */
function AgreementLine({ agreement }: { agreement: MakaAgreement }) {
  return (
    <p className="tbl-note fit" id="fit-line">
      <span className="fit-ic">
        <InfoTip label="AI 基準の区切りの説明">{GRADE_BOUNDS_HINT}</InfoTip>
      </span>
      <span className="fit-t">
        {'段階の区切りと MAKA の評価 '}
        <b>{agreement.recordCount}</b>
        {'局: ぴったり '}
        <b>{percentText(agreement.exact)}</b>
        {'・±1段階以内 '}
        <b>{percentText(agreement.withinOne)}</b>
        <span className="fit-s">（区切りは決まった表です。MAKA の評価を入れると、その局も比べます）</span>
      </span>
    </p>
  );
}

/** 1 つの局の迷いの札（無ければ、何も出さない）。 */
function KyokuChips({ chips, onJump }: { chips: readonly MarkChip[]; onJump: HandTableProps['onJumpToMark'] }) {
  if (chips.length === 0) return null;
  return (
    <span className="mk-chips">
      {chips.map((chip) => (
        <button
          key={chip.markId}
          type="button"
          className="mk-chip"
          data-kind={chip.kind}
          aria-label={chip.label}
          onClick={() => onJump?.(chip.markId)}
        >
          {chip.kind === 'chosen' && <Icon name="check" className="mk-ck" />}
          <b>{chip.head}</b> <span>{chip.what}</span>
        </button>
      ))}
    </span>
  );
}

/** 自分の評価のボタンの名前。見える文字（点線の「付ける」）を、名前の一部にする（ラベルの文字と名前をそろえる）。 */
function selfButtonLabel(label: string, value: Rating | null): string {
  return value === null ? `${label}の自分の評価を付ける` : `${label}の自分の評価（${RATING_GLYPH[value]}）`;
}

/** MAKA のボタンの名前。見える文字（点線の「入力」）を、名前の一部にする。 */
function makaButtonLabel(label: string, value: Grade | null): string {
  return value === null ? `${label}の MAKA を入力` : `${label}の MAKA ${value}`;
}

function SelfCell({ row, onSelfRating }: { row: HandRow; onSelfRating: HandTableProps['onSelfRating'] }) {
  const current: SelfRatingValue = row.self ?? 'none';
  return (
    <span className="self">
      <MenuSelect
        className={row.self === null ? 'ghost' : 'self-btn'}
        label={selfButtonLabel(row.label, row.self)}
        menuLabel={`${row.label}の自分の評価`}
        items={SELF_OPTIONS.map((option) => ({
          key: option.value,
          label: option.label,
          icon: option.value === 'none' ? undefined : <RatingShape rating={option.value} />,
          hideLabel: option.value !== 'none',
          checked: option.value === current,
          onSelect: () => onSelfRating(row, option.value),
        }))}
      >
        {row.self === null ? (
          '付ける'
        ) : (
          <span className="gl">
            <RatingShape rating={row.self} />
          </span>
        )}
      </MenuSelect>
      {row.flagged && (
        <span className="flag" role="img" aria-label="AI 基準と大きく違います">
          <Icon name="flag" />
        </span>
      )}
    </span>
  );
}

function AiCell({ grade, ratingText: rating }: { grade: Grade | null; ratingText: string | null }) {
  if (grade === null) return <span className="quiet">判断なし</span>;
  return (
    <span className="ai">
      <GradeBadge grade={grade} />
      {rating !== null && <span className="mono">{rating}</span>}
    </span>
  );
}

function MakaCell({
  label,
  value,
  onChange,
}: {
  label: string;
  value: Grade | null;
  onChange: (grade: Grade | undefined) => void;
}) {
  return (
    <MenuSelect
      className={value === null ? 'ghost' : 'sel-btn maka-btn'}
      label={makaButtonLabel(label, value)}
      menuLabel={`${label}の MAKA`}
      items={[
        { key: 'none', label: 'なし', checked: value === null, onSelect: () => onChange(undefined) },
        ...DISPLAY_GRADES.map((grade) => ({
          key: grade,
          label: grade,
          checked: grade === value,
          onSelect: () => onChange(grade),
        })),
      ]}
    >
      {value === null ? (
        '入力'
      ) : (
        <>
          <span className="sel-v">{value}</span>
          <Icon name="chevronDown" className="sel-ic" />
        </>
      )}
    </MenuSelect>
  );
}

/** 局の名前。飛べる行は、通して見る画面のその局へ飛ぶボタン（U-67）。ほかは、ただの文字。 */
function KyokuName({
  row,
  onOpenKyoku,
  canOpenKyoku,
}: {
  row: HandRow;
  onOpenKyoku: HandTableProps['onOpenKyoku'];
  canOpenKyoku: HandTableProps['canOpenKyoku'];
}) {
  if (onOpenKyoku === undefined || canOpenKyoku?.(row) === false) return <span className="hx-name">{row.label}</span>;
  return (
    <button type="button" className="hx-jump" aria-label={`${row.label}を通して見る画面で開く`} onClick={() => onOpenKyoku(row)}>
      {row.label}
    </button>
  );
}
