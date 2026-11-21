import { describe, expect, it } from 'vitest';

import {
  compareBoardEntries,
  pickLeader,
  previousMonth,
  scoreAfterPoint,
  scoreFor,
  type BoardEntry,
  type LeaderboardScore,
} from './score';

describe('previousMonth', () => {
  it.each([
    ['2026-11', '2026-10'],
    ['2026-01', '2025-12'],
    ['2024-03', '2024-02'],
  ])('%s → %s', (month, expected) => {
    expect(previousMonth(month)).toBe(expected);
  });
});

describe('scoreAfterPoint (D-201)', () => {
  it('the first point ever: 1, nothing before', () => {
    expect(scoreAfterPoint(null, '2026-11', 5)).toEqual({
      month: '2026-11',
      points: 1,
      lastPointAtMs: 5,
      prev: null,
    });
  });

  it('every change scores, the same item twice in a day included (owner: 10 → 7, then 7 → 6)', () => {
    const one = scoreAfterPoint(null, '2026-11', 1);
    const two = scoreAfterPoint(one, '2026-11', 2);
    expect(two).toEqual({ month: '2026-11', points: 2, lastPointAtMs: 2, prev: null });
  });

  it('the first point of the next month: last month becomes prev, the new month starts at 1', () => {
    const october: LeaderboardScore = {
      month: '2026-10',
      points: 42,
      lastPointAtMs: 10,
      prev: { month: '2026-09', points: 7, lastPointAtMs: 3 },
    };
    expect(scoreAfterPoint(october, '2026-11', 20)).toEqual({
      month: '2026-11',
      points: 1,
      lastPointAtMs: 20,
      prev: { month: '2026-10', points: 42, lastPointAtMs: 10 },
    });
  });

  it('after a month without points: a fresh start, nothing older kept', () => {
    const september: LeaderboardScore = {
      month: '2026-09',
      points: 42,
      lastPointAtMs: 10,
      prev: null,
    };
    expect(scoreAfterPoint(september, '2026-11', 20)).toEqual({
      month: '2026-11',
      points: 1,
      lastPointAtMs: 20,
      prev: null,
    });
  });

  it('across a year', () => {
    const december: LeaderboardScore = {
      month: '2025-12',
      points: 3,
      lastPointAtMs: 1,
      prev: null,
    };
    expect(scoreAfterPoint(december, '2026-01', 2).prev).toEqual({
      month: '2025-12',
      points: 3,
      lastPointAtMs: 1,
    });
  });
});

describe('scoreFor', () => {
  const doc: LeaderboardScore = {
    month: '2026-11',
    points: 4,
    lastPointAtMs: 9,
    prev: { month: '2026-10', points: 8, lastPointAtMs: 2 },
  };
  it('the current month, the month before, or nothing', () => {
    expect(scoreFor(doc, '2026-11')?.points).toBe(4);
    expect(scoreFor(doc, '2026-10')?.points).toBe(8);
    expect(scoreFor(doc, '2026-09')).toBeNull();
  });
});

describe('the board order and the leader', () => {
  const e = (uid: string, points: number, lastPointAtMs: number): BoardEntry => ({
    uid,
    name: uid,
    points,
    lastPointAtMs,
  });

  it('more points first; a tie goes to whoever reached it first; then the uid', () => {
    const sorted = [e('c', 5, 30), e('a', 9, 50), e('b', 5, 10), e('d', 5, 10)].sort(
      compareBoardEntries,
    );
    expect(sorted.map((x) => x.uid)).toEqual(['a', 'b', 'd', 'c']);
  });

  it('the leader; nobody with points: none', () => {
    expect(pickLeader([e('a', 3, 5), e('b', 3, 4)])?.uid).toBe('b');
    expect(pickLeader([])).toBeNull();
    expect(pickLeader([e('a', 0, 5)])).toBeNull();
  });
});
