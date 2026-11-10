/**
 * 答え合わせの一言「僅差の局面: 2位は1位の 0.42 倍」（U-63、E-64）の、画面の試験。
 * いまの設定の割合で僅差の局面の問題だけに出る。答える前は DOM にも無い（U-1）。
 */
import { closeCallRatioOf, isCloseCall, type Decision } from '@jantama/engine';
import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderQuiz } from '../../../tests/study-harness';
import { revealed } from '../../../tests/reveal';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 9, 22, 0, 0));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const NOTE = /^僅差の局面: 2位は1位の \d\.\d\d 倍$/;

/** 1/4 では僅差、1/2 では僅差でない打牌の判断（f9da）。 */
const quarterOnly = (d: Decision) => isCloseCall(d, 0.25) && !isCloseCall(d, 0.5);
/** 1/2 でも僅差の打牌の判断。 */
const half = (d: Decision) => isCloseCall(d, 0.5);
/** 巡目が 7 以上で、1/4 でも僅差でない打牌の判断。 */
const plain = (d: Decision) => d.kind === 'discard' && d.entry.junme >= 7 && !isCloseCall(d, 0.25);

async function solve(user: ReturnType<typeof renderQuiz>['user']) {
  await user.click(screen.getAllByRole('button', { name: /を切る$/ })[0] as HTMLElement);
  await user.type(screen.getByLabelText('理由（1行）'), '試験');
  await user.click(screen.getByRole('button', { name: '答え合わせ' }));
  await revealed();
}

describe('U-63 答え合わせの「僅差の局面: 2位は1位の 0.42 倍」', () => {
  it('僅差の局面の答え合わせに、1 行出る。倍率は 2位 / 1位 の確率を小数 2 桁で。答える前は、DOM にも無い', async () => {
    const { user, decision } = renderQuiz({ report: 'fx1a', find: half });
    expect(document.body.textContent).not.toMatch(/僅差/);
    expect(document.querySelector('[data-ai="close-call"]')).toBeNull();
    await solve(user);
    const note = document.querySelector('[data-ai="close-call"]') as HTMLElement;
    expect(note).not.toBeNull();
    expect(note.textContent).toMatch(NOTE);
    expect(note.textContent).toBe(`僅差の局面: 2位は1位の ${(closeCallRatioOf(decision) as number).toFixed(2)} 倍`);
    // 答えの結果（正解・不正解）の欄のあとに置く
    expect(document.querySelector('[data-ai="verdict"] + [data-ai="close-call"]')).not.toBeNull();
  });

  it('僅差でない判断（割合に満たない・7 巡目より前・打牌でない判断）には出ない', async () => {
    const { user } = renderQuiz({ report: 'fx1a', find: plain });
    await solve(user);
    expect(document.querySelector('[data-ai="close-call"]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/僅差の局面:/);
  });

  it('割合は設定のもの: 1/4 だけで僅差の局面は、設定が 1/2 なら出ない', async () => {
    const quarter = renderQuiz({ report: 'fx1a', find: quarterOnly });
    await solve(quarter.user);
    expect(document.querySelector('[data-ai="close-call"]')?.textContent).toMatch(NOTE);
    cleanup();
    const strict = renderQuiz({ report: 'fx1a', find: quarterOnly, closeCallRatio: 0.5 });
    await solve(strict.user);
    expect(document.querySelector('[data-ai="close-call"]')).toBeNull();
  });
});
