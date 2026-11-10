/**
 * 種つきの乱数と、「同じ局の問題を隣り合わせない」並べ方（E-65、E-66、F25）。
 *
 * エンジンは時計にも標準の乱数にも触れない決まりなので、出題の乱数は、日付などの文字列から作る種で決める
 * （同じ日付・同じ問題からは、同じ組・同じ並びになる）。乱数は mulberry32、種の文字列は FNV-1a で 32 ビットにする。
 */

/** 文字列を 32 ビットの種にする（FNV-1a。最後に混ぜて、似た文字列が近い値にならないようにする）。 */
export function hashSeed(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/** 種の文字列から作る乱数（0 以上 1 未満を返す関数。mulberry32）。同じ文字列からは、同じ列が出る。 */
export function createRng(seed: string): () => number {
  let state = hashSeed(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 配列をその場でかき混ぜる（Fisher–Yates）。 */
export function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const swap = items[i] as T;
    items[i] = items[j] as T;
    items[j] = swap;
  }
  return items;
}

/**
 * 残りの数 `counts`（組ごと）を、直前の組が `last` のあとに、隣り合う組が同じにならないよう並べられるか。
 * 組 h の数が、並べられる位置の数（直前と同じ組は、先頭に置けないので 1 つ少ない）を超えなければ並べられる。
 */
function canArrange(counts: ReadonlyMap<string, number>, total: number, last: string | null): boolean {
  for (const [group, count] of counts) {
    const room = group === last ? Math.floor(total / 2) : Math.ceil(total / 2);
    if (count > room) return false;
  }
  return true;
}

/**
 * `items` を、隣り合う 2 つが同じ組（`groupOf` が同じ）にならないよう、ランダムに並べ直す。
 * そう並べられる組の数なら、必ずそう並べる（そうでないときは、同じ組が隣り合うのをできるだけ減らす）。
 * `previousGroup` を渡すと、先頭にその組のものを置かない（できるかぎり）。
 * 乱数 `rng` は、同じ種からは同じ列が出るもの（`createRng`）を渡す。
 */
export function arrangeApart<T>(
  items: readonly T[],
  groupOf: (item: T) => string,
  rng: () => number,
  previousGroup: string | null = null,
): T[] {
  const pool = shuffleInPlace(
    items.map((item) => ({ item, group: groupOf(item) })),
    rng,
  );
  const counts = new Map<string, number>();
  for (const { group } of pool) counts.set(group, (counts.get(group) ?? 0) + 1);

  const result: T[] = [];
  let last = previousGroup;
  while (pool.length > 0) {
    const total = pool.length - 1;
    // 1) 直前と違う組で、置いたあとも最後まで並べられるもの
    let eligible: number[] = [];
    pool.forEach((entry, index) => {
      if (entry.group === last) return;
      const after = new Map(counts);
      after.set(entry.group, (counts.get(entry.group) ?? 0) - 1);
      if (canArrange(after, total, entry.group)) eligible.push(index);
    });
    // 2) 並べきれないとき: 直前と違う組のうち、残りがいちばん多い組（隣り合う数をいちばん減らす）
    if (eligible.length === 0) {
      let most = 0;
      for (const entry of pool) if (entry.group !== last) most = Math.max(most, counts.get(entry.group) ?? 0);
      if (most > 0) {
        eligible = pool.flatMap((entry, index) => (entry.group !== last && (counts.get(entry.group) ?? 0) === most ? [index] : []));
      }
    }
    // 3) 直前と違う組が残っていないとき: どれでも
    if (eligible.length === 0) eligible = pool.map((_, index) => index);
    const at = eligible[Math.floor(rng() * eligible.length)] as number;
    const [picked] = pool.splice(at, 1);
    if (picked === undefined) break;
    counts.set(picked.group, (counts.get(picked.group) ?? 0) - 1);
    result.push(picked.item);
    last = picked.group;
  }
  return result;
}

/**
 * 並びの順を保ったまま、隣り合う 2 つが同じ組にならないよう、動かす（解き直しの並び。E-66）。
 * 先頭から順に、直前と違う組の、いちばん前のものを置く（そう並べられるときは、必ずそう並べる）。
 * 並べられないときは、残りのいちばん前のものを置く。
 */
export function spreadStable<T>(items: readonly T[], groupOf: (item: T) => string): T[] {
  const pool = items.map((item) => ({ item, group: groupOf(item) }));
  const counts = new Map<string, number>();
  for (const { group } of pool) counts.set(group, (counts.get(group) ?? 0) + 1);
  const result: T[] = [];
  let last: string | null = null;
  while (pool.length > 0) {
    const total = pool.length - 1;
    let at = pool.findIndex((entry) => {
      if (entry.group === last) return false;
      const after = new Map(counts);
      after.set(entry.group, (counts.get(entry.group) ?? 0) - 1);
      return canArrange(after, total, entry.group);
    });
    if (at < 0) at = pool.findIndex((entry) => entry.group !== last);
    if (at < 0) at = 0;
    const [picked] = pool.splice(at, 1);
    if (picked === undefined) break;
    counts.set(picked.group, (counts.get(picked.group) ?? 0) - 1);
    result.push(picked.item);
    last = picked.group;
  }
  return result;
}
