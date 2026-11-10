import { tileLabel, type BoardState, type OpenSeat, type RiverTile, type Seat, type Tile as TileCode, type Wind } from '@jantama/engine';
import { createContext, useContext, useId, type CSSProperties, type ReactNode } from 'react';

import { InfoTip } from '../InfoTip';
import { TenpaiChip } from '../reads/TenpaiChip';
import { doraOfMarker, isDoraTile } from './dora';
import { layoutMeld, MELD_NAME } from './meldLayout';
import { BackTile, Tile } from './Tile';
import { tableExtent } from './steps';
import { tileName } from './tiles';
import { TableAreaContext } from './useTableFit';

/**
 * 狭い配置で、卓の上に局・本場・残りの 1 行（`.info-strip`）を作るか。既定は作る。
 * 通して見る画面は、同じ情報を操作の段の見出しに出す（F25）ので、false にして、この行を作らない。
 */
export const InfoStripContext = createContext(true);

/** 盤面の外側の決まり（巡目を行き来しても変わらないもの）。 */
export interface BoardInfo {
  /** 本人の席（画面の下）。 */
  me: Seat;
  oya: Seat;
  /** 席ごとの自風。 */
  winds: readonly Wind[];
  /** 局の名前。例: 東4局。 */
  round: string;
  honba: number;
  /** 河の段の数（巡目を行き来しても、卓の大きさが変わらないようにそろえる）。 */
  rows: number;
  /** リーチ宣言牌（横向き）の分の余白を取るか。 */
  riichiAny: boolean;
}

const WIND_NAME: Readonly<Record<Wind, string>> = { E: '東', S: '南', W: '西', N: '北' };
const RELATION = { bottom: '自分', right: '下家', top: '対面', left: '上家' } as const;
type Position = keyof typeof RELATION;

/** 盤面の外側の決まりを作る。`steps` は、行き来する盤面すべて（卓の大きさをそろえるため）。 */
export function boardInfoOf(board: BoardState, steps: readonly BoardState[]): BoardInfo {
  const { rows, riichiAny } = tableExtent(steps);
  return {
    me: board.playerId,
    oya: board.oya,
    winds: board.seatWinds,
    round: `${WIND_NAME[board.roundWind]}${board.kyoku}局`,
    honba: board.honba,
    rows,
    riichiAny,
  };
}

function groupedNumber(value: number): string {
  return value.toLocaleString('ja-JP');
}

/**
 * 他家の手牌（盤面の、他家の河の外側）の、開け閉めの状態。F14（R16-7）: どれか 1 人の手牌を押すと、3 人分が表向きに開き、もう一度押すと 3 人分が閉じる。
 * 河を押しても何も起きない。閉じている間は、裏向きの牌（枚数は、盤面の `handCounts`・`handDrawn`。牌は DOM に無い）。
 */
export interface BoardHands {
  /** 開いている状態か（`available` が false のときは、開いていても、裏向きのまま）。 */
  open: boolean;
  /** 押せるか。答える場面（迷い・不一致）と出題・解き直しは、答えるまで押せず、表向きの牌も DOM に出さない（U-1・U-35）。 */
  available: boolean;
  /** 開いているときの、他家の手牌（下家・対面・上家）。閉じているとき・押せないときは null（作らない）。 */
  seats: readonly OpenSeat[] | null;
  onToggle: () => void;
}

interface BoardProps {
  info: BoardInfo;
  /** 見せる盤面。 */
  step: BoardState;
  /** ドラ表示牌が指す牌の種類。設定が切のときは null（強調しない）。 */
  dora: ReadonlySet<number> | null;
  /** いま鳴ける牌（他家の打牌）を、その席の河の最後の牌に印する（鳴きの判断）。 */
  target?: Seat | null;
  /** 直前の打牌を、その席の河の最後の牌に印する（半荘を通して見る画面）。 */
  latest?: Seat | null;
  /** 他家の手牌の開け閉め。 */
  hands: BoardHands;
  /** 聴牌になった打牌の枠（他家の手牌を開いているときだけ渡す）。席 → その席の河の位置（0 から）の集合。 */
  tenpai?: ReadonlyMap<number, ReadonlySet<number>>;
  /** 読み（F23）の、他家の聴牌の確率の札（席 → 確率 0〜1）。読みを出してよい場面で、読みの場面があるときだけ渡す。中央の箱の、その席の点数の下に出す。 */
  reads?: ReadonlyMap<number, number> | null;
}

function riverLabel(position: Position, info: BoardInfo, seat: Seat): string {
  return `${RELATION[position]}（${WIND_NAME[info.winds[seat] as Wind]}家）の河`;
}

function RiverItem({
  tile,
  dora,
  mark,
  tenpai,
}: {
  tile: RiverTile;
  dora: ReadonlySet<number> | null;
  mark: 'target' | 'latest' | null;
  /** 他家が聴牌になった打牌か（枠と三角。色だけに頼らない）。 */
  tenpai: boolean;
}) {
  const called = tile.calledBy !== null;
  // 鳴かれて薄くなった牌には、ドラの強調を付けない（鳴いた副露の側が受け持つ）
  const isDora = !called && isDoraTile(tile.tile, dora);
  const classes = [
    tile.tsumogiri ? 'tg' : '',
    called ? 'called' : '',
    mark === 'target' ? 'target' : mark === 'latest' ? 'latest' : '',
    tenpai ? 'tp' : '',
  ]
    .filter((c) => c !== '')
    .join(' ');
  const alt =
    tileName(tile.tile) +
    (tile.tsumogiri ? '（ツモ切り）' : '') +
    (called ? '（鳴かれた牌）' : '') +
    (mark === 'target' ? '（鳴ける牌）' : mark === 'latest' ? '（直前の打牌）' : '') +
    (tile.riichi ? '（リーチ宣言牌）' : '') +
    (tenpai ? '（聴牌になった打牌）' : '');
  return (
    <li className={`rt${tile.riichi ? ' sw' : ''}`}>
      <Tile tile={tile.tile} className={classes} alt={alt} dora={isDora} />
    </li>
  );
}

/**
 * 副露 1 つ（雀魂と同じ並べ方）。盤面では `li`（副露の一覧の項目）、検討ログの行の手牌では、ボタンの中に置くので `span`。
 * 牌の大きさは、`--mw`（幅）と `--mh`（高さ）で決まる。
 */
export function Meld({
  meld,
  seat,
  dora,
  as: Wrapper = 'li',
}: {
  meld: BoardState['melds'][number][number];
  seat: Seat;
  dora: ReadonlySet<number> | null;
  as?: 'li' | 'span';
}) {
  const layout = layoutMeld(meld, seat);
  const face = (tile: TileCode) => <Tile tile={tile} dora={isDoraTile(tile, dora)} />;
  return (
    <Wrapper className="meld" data-kind={MELD_NAME[layout.kind]}>
      {layout.tiles.map((tile, index) => {
        const key = `${index}${tile}`;
        if (layout.kind === 'ankan') {
          const back = index === 0 || index === layout.tiles.length - 1;
          return (
            <span className="mt" key={key}>
              {back ? <BackTile /> : face(tile)}
            </span>
          );
        }
        if (index === layout.side) {
          if (layout.kind === 'kakan' && layout.added !== undefined) {
            return (
              <span className="mt stack" key={key}>
                <span className="sw1">{face(tile)}</span>
                <span className="sw1">{face(layout.added)}</span>
              </span>
            );
          }
          return (
            <span className="mt sw" key={key}>
              {face(tile)}
            </span>
          );
        }
        return (
          <span className="mt" key={key}>
            {face(tile)}
          </span>
        );
      })}
    </Wrapper>
  );
}

/** 手牌の牌 1 枚（裏向き。牌は読み上げない。ボタンの名前と説明が読み上げる）。 */
function BackFace() {
  return <span className="tile back" aria-hidden="true" />;
}

/**
 * 他家 1 人の手牌（盤面の、その人の河の外側）。ボタン 1 つで、どの人のを押しても、他家 3 人の手牌が開閉する。
 * 閉じている間は裏向きの牌（枚数とツモ牌の有無は、盤面から）。表向きは、開いていて押せるときだけ描く（答える前は、牌が DOM に無い）。
 * 持ち主の向きで作って、河と同じ向きに回す（対面は 180 度、上家・下家は 90 度）。ツモ牌は、手牌から少し離す。
 */
function OpponentHand({
  position,
  seat,
  step,
  dora,
  hands,
}: {
  position: 'right' | 'top' | 'left';
  seat: Seat;
  step: BoardState;
  dora: ReadonlySet<number> | null;
  hands: BoardHands;
}) {
  const faceUp = hands.open && hands.available && hands.seats !== null;
  const shown = faceUp ? hands.seats?.find((candidate) => candidate.seat === seat) : undefined;
  const descId = useId();
  const who = `${RELATION[position]}の手牌`;
  const count = step.handCounts[seat] ?? 0;
  const hasDrawn = step.handDrawn[seat] ?? false;
  let description: string;
  if (shown !== undefined) {
    const names = shown.hand.map((tile) => tileName(tile)).join('、');
    description = `${who}: ${names}${shown.drawn === null ? '' : `、ツモ牌 ${tileName(shown.drawn)}`}。押すと、他家 3 人の手牌が閉じます`;
  } else if (hands.available) {
    description = `${who}（裏向き ${count}枚）。押すと、他家 3 人の手牌が開きます`;
  } else {
    description = `${who}（裏向き ${count}枚）。答えを出すまで開けません`;
  }
  return (
    <div className={`hzone ${position}`}>
      <button
        type="button"
        className="ohand"
        data-seat={seat}
        data-open={shown !== undefined ? '1' : '0'}
        aria-pressed={shown !== undefined}
        aria-label={shown !== undefined ? '他家の手牌を閉じる' : '他家の手牌を開く'}
        aria-describedby={descId}
        disabled={!hands.available}
        onClick={hands.onToggle}
      >
        {shown !== undefined ? (
          <>
            {shown.hand.map((tile, index) => (
              <Tile key={`${index}${tile}`} tile={tile} dora={isDoraTile(tile, dora)} />
            ))}
            {shown.drawn !== null && (
              <span className="hdraw">
                <Tile tile={shown.drawn} alt={`${tileName(shown.drawn)}（ツモ牌）`} dora={isDoraTile(shown.drawn, dora)} />
              </span>
            )}
          </>
        ) : (
          <>
            {Array.from({ length: Math.max(0, count - (hasDrawn ? 1 : 0)) }, (_, index) => (
              <BackFace key={index} />
            ))}
            {hasDrawn && (
              <span className="hdraw">
                <BackFace />
              </span>
            )}
          </>
        )}
      </button>
      <span className="sr-only" id={descId}>
        {description}
      </span>
    </div>
  );
}

/** 牌の名前を並べた言い方（読み上げ用）。例: 4m・北。 */
function tilesText(tiles: readonly TileCode[]): string {
  return tiles.map((tile) => tileLabel(tile)).join('・');
}

/** 王牌の列の牌の数と、ドラ表示牌の最初の位置（左から 3 枚目）。 */
const WALL_SIZE = 7;
const WALL_FIRST_MARKER = 2;

/**
 * 中央の箱の、王牌の列と、ドラ表示牌が指すドラ（U-44）。列の左から 3 枚目が最初の表示牌で、カンドラは右へ続く（最大 5 枚）。
 * ほかは裏向きの飾りとして、列のすぐ右に「→ ドラ」と、各表示牌が指すドラを並べる。
 * 窓が狭く卓が小さいときも、中央の箱に出す。設定「ドラを目立たせる」の黄色は、この牌には付けない（手牌・河・副露の牌だけ）。
 * 牌の画像は飾り（名前は、まとめて 1 つの文で読み上げる）。行は折り返さず、箱が狭いときは「ドラ」を隠し、牌を小さくする（quiz.css の cbox）。
 */
function DoraRow({ markers }: { markers: readonly TileCode[] }) {
  if (markers.length === 0) return null;
  const doras = markers.map((marker) => doraOfMarker(marker));
  return (
    <span
      className="dora"
      role="group"
      aria-label={`ドラ表示牌 ${tilesText(markers)}、ドラ ${tilesText(doras)}`}
      data-n={Math.min(markers.length, WALL_SIZE - WALL_FIRST_MARKER)}
      style={{ '--n': markers.length } as CSSProperties}
    >
      <span className="wall" aria-hidden="true">
        {Array.from({ length: WALL_SIZE }, (_, index) => {
          const marker = index < WALL_FIRST_MARKER ? undefined : markers[index - WALL_FIRST_MARKER];
          return marker === undefined ? <BackFace key={index} /> : <Tile key={index} tile={marker} alt="" />;
        })}
      </span>
      <span className="dora-to">
        <span className="dora-arrow" aria-hidden="true">
          →
        </span>
        <span className="dora-l" aria-hidden="true">
          ドラ
        </span>
        <span className="dora-t">
          {doras.map((tile, index) => (
            <Tile key={`${index}${tile}`} tile={tile} alt="" />
          ))}
        </span>
      </span>
    </span>
  );
}

/** 卓の配置（雀魂と同じ並び。河を四方に置く。副露は持ち主の右手側の角。他家の手牌は、他家の河の外側）。 */
export function Board({ info, step, dora, target = null, latest = null, hands, tenpai, reads = null }: BoardProps) {
  const bindArea = useContext(TableAreaContext);
  const infoStrip = useContext(InfoStripContext);
  const me = info.me;
  const seatAt: Record<Position, Seat> = {
    bottom: me,
    right: ((me + 1) % 4) as Seat,
    top: ((me + 2) % 4) as Seat,
    left: ((me + 3) % 4) as Seat,
  };

  const zone = (position: Position) => {
    const seat = seatAt[position];
    const river = step.rivers[seat] ?? [];
    const last = river.length - 1;
    return (
      <div className={`zone ${position}`}>
        <ol className="river" aria-label={riverLabel(position, info, seat)}>
          {river.map((tile, index) => (
            <RiverItem
              key={`${index}${tile.tile}`}
              tile={tile}
              dora={dora}
              mark={index === last && target === seat ? 'target' : index === last && latest === seat ? 'latest' : null}
              tenpai={tenpai?.get(seat)?.has(index) === true}
            />
          ))}
        </ol>
      </div>
    );
  };

  const corner = (position: Position, name: 'tl' | 'tr' | 'bl' | 'br') => {
    const seat = seatAt[position];
    const melds = step.melds[seat] ?? [];
    if (melds.length === 0) return <div className={`corner ${name}`} />;
    return (
      <div className={`corner ${name}`}>
        <ul className="melds" aria-label={`${RELATION[position]}の副露`}>
          {melds.map((meld, index) => (
            <Meld key={index} meld={meld} seat={seat} dora={dora} />
          ))}
        </ul>
      </div>
    );
  };

  const score = (position: Position) => {
    const seat = seatAt[position];
    const isOya = info.oya === seat;
    const riichi = (step.riichi[seat] ?? 'none') !== 'none';
    const chip = position === 'bottom' ? undefined : reads?.get(seat);
    return (
      <div className={`score ${position}${position === 'bottom' ? ' me' : ''}`}>
        <span className="who">
          <span className={`wind${isOya ? ' oya' : ''}`}>
            {WIND_NAME[info.winds[seat] as Wind]}
            {isOya && <span className="sr-only">（親）</span>}
          </span>
          <span className="rel">{RELATION[position]}</span>
        </span>
        <span className="pts">{groupedNumber(step.scores[seat] ?? 0)}</span>
        {riichi && <span className="rch">リーチ</span>}
        {chip !== undefined && <TenpaiChip probability={chip} />}
      </div>
    );
  };

  const honba = `${info.honba}本場${step.kyotaku > 0 ? ` · 供託${step.kyotaku}` : ''}`;
  const tableStyle = { '--rows': info.rows, '--ri': info.riichiAny ? 1 : 0 } as CSSProperties;

  return (
    <div className="table-wrap">
      {/* 狭いときは、局・本場・残りを、中央の箱の外（卓の上）の 1 行にまとめる。ドラ表示牌は、どの幅でも中央の箱に出す。通して見る画面は、操作の段の見出しに出すので、この行は作らない */}
      {infoStrip && (
        <div className="info-strip">
          <span className="is-round">{info.round}</span>
          <span>{honba}</span>
          <span>
            残り<b>{step.tilesLeft}</b>枚
          </span>
        </div>
      )}
      {/* 卓を置く場所。卓の列に卓・手牌と右の欄が横に並ぶ配置では、卓の列の残りの高さいっぱいの枠になり、卓の牌の幅は、この枠の高さと幅から決まる（quiz.css） */}
      <div className="table-area" ref={bindArea}>
        <div className="table" role="group" aria-label="卓（4人の河・副露・点数）" style={tableStyle}>
          {corner('top', 'tl')}
          {zone('top')}
          {corner('right', 'tr')}
          {zone('left')}
          <div className="center">
            {score('top')}
            {score('left')}
            <div className="info">
              <span className="round">{info.round}</span>
              <span className="honba">{honba}</span>
              <span className="rest">
                残り<b>{step.tilesLeft}</b>枚
              </span>
            </div>
            <span className="round-s" aria-hidden="true">
              {info.round}
            </span>
            <DoraRow markers={step.doraMarkers} />
            {score('right')}
            {score('bottom')}
          </div>
          {zone('right')}
          {corner('left', 'bl')}
          {zone('bottom')}
          {corner('bottom', 'br')}
          <OpponentHand position="right" seat={seatAt.right} step={step} dora={dora} hands={hands} />
          <OpponentHand position="top" seat={seatAt.top} step={step} dora={dora} hands={hands} />
          <OpponentHand position="left" seat={seatAt.left} step={step} dora={dora} hands={hands} />
        </div>
      </div>
    </div>
  );
}

/** 他家の手牌を開けるときに、凡例に添える 1 行（R16-7）。 */
export const HANDS_HINT = '他家の手牌は、押すと3人とも開きます（もう一度押すと閉じます）';

interface LegendProps {
  riichi: boolean;
  called: boolean;
  /** 鳴ける牌の印を出すか（鳴きの判断）。 */
  call: boolean;
  /** 直前の打牌の印を出すか（半荘を通して見る画面）。 */
  latest?: boolean;
  /** 「聴牌になった打牌」の印を出すか（他家の手牌を開いているとき。F14、R16-7）。 */
  tenpai?: boolean;
  /** 「ドラ」の印を出すか（設定「ドラを目立たせる」が入のとき）。 */
  dora?: boolean;
  /** 「他家の手牌は、押すと…」の 1 行を出すか（他家の手牌を開けるとき）。 */
  handsHint?: boolean;
}

/** 凡例（盤面の見方）の中身。説明のアイコン（`BoardTools`）の重なりに入る。 */
export function Legend({ riichi, called, call, latest = false, tenpai = false, dora = false, handsHint = false }: LegendProps) {
  const face = <img src="/tiles/Chun.svg" alt="" draggable={false} />;
  return (
    <>
      <ul className="legend" aria-label="凡例">
        <li>
          <span className="tile tg">{face}</span>ツモ切り
        </li>
        {riichi && (
          <li>
            <span className="sw-demo">
              <span className="tile">{face}</span>
            </span>
            リーチ宣言牌
          </li>
        )}
        {called && (
          <li>
            <span className="tile called">{face}</span>鳴かれた牌
          </li>
        )}
        {latest && (
          <li>
            <span className="tile latest">{face}</span>直前の打牌
          </li>
        )}
        {call && (
          <li>
            <span className="tile target">{face}</span>鳴ける牌
          </li>
        )}
        {tenpai && (
          <li>
            <span className="tile tp">{face}</span>聴牌になった打牌
          </li>
        )}
        {dora && (
          <li className="lg-dora">
            <span className="tile is-dora">{face}</span>ドラ
          </li>
        )}
      </ul>
      {handsHint && <p className="hands-hint">{HANDS_HINT}</p>}
    </>
  );
}

/**
 * 卓のすぐ上の 1 行の左端に出す物。通して見る画面が、場面の札（向聴数・実戦の行動・迷い・悪手）を渡す（見出しをやめたので、ここに置く）。
 * 札は 1 行に収める（行の高さを変えない）ので、場面の有る無しで卓が動かない。出題の画面は渡さない。
 */
export const BoardLeadContext = createContext<ReactNode>(null);

/**
 * 卓のすぐ上の右端の 1 行: 過去の盤面を見ているときの旗（文字のまま。説明の外）と、盤面の見方（凡例と、他家の手牌の一言）を出す説明のアイコン。
 * 凡例を卓の下に並べていたぶんの高さを、手牌の上の棒の帯（`--band`）に回すため、アイコンの中に入れた。
 * 出題・解き直しの答え合わせのあとは、「読み」の切り替え（F23。`reads`）が、アイコンの左に並ぶ（行の高さは変えない）。
 */
export function BoardTools({ pastView, reads, ...legend }: LegendProps & { pastView: boolean; reads?: ReactNode }) {
  const lead = useContext(BoardLeadContext);
  return (
    <div className="board-tools">
      {lead}
      {pastView && <span className="past-flag">過去の盤面</span>}
      {reads}
      <InfoTip label="盤面の見方" popClassName="legend-pop">
        <Legend {...legend} />
      </InfoTip>
    </div>
  );
}

/** 河のどこかに、鳴かれた牌があるか（凡例に出す）。 */
export function anyCalled(steps: readonly BoardState[]): boolean {
  return steps.some((step) => step.rivers.some((river) => river.some((tile) => tile.calledBy !== null)));
}
