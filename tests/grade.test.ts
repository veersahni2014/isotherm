import { describe, expect, it } from 'vitest';
import {
  GRADES,
  formatMultiplier,
  gradeForScore,
  gradeOrdinal,
  gradeRun,
  isGradeTier,
  type GradeTier,
} from '../src/game/grade';

describe('gradeForScore', () => {
  it('maps every tier boundary with lower bounds inclusive', () => {
    const cases: Array<[number, GradeTier]> = [
      [0, 'F'],
      [299, 'F'],
      [300, 'E'],
      [449, 'E'],
      [450, 'D'],
      [549, 'D'],
      [550, 'C'],
      [649, 'C'],
      [650, 'B'],
      [749, 'B'],
      [750, 'A'],
      [849, 'A'],
      [850, 'S'],
      [949, 'S'],
      [950, 'S+'],
      [1000, 'S+'],
    ];
    for (const [score, tier] of cases) {
      expect(gradeForScore(score).tier, `score ${score}`).toBe(tier);
    }
  });

  it('clamps out-of-range and non-finite scores', () => {
    expect(gradeForScore(-10).tier).toBe('F');
    expect(gradeForScore(1200).tier).toBe('S+');
    expect(gradeForScore(Number.NaN).tier).toBe('F');
  });

  it('uses the locked multiplier ladder', () => {
    const multipliers = Object.fromEntries(GRADES.map((grade) => [grade.tier, grade.multiplier]));
    expect(multipliers).toEqual({
      'S+': 2,
      S: 1.75,
      A: 1.5,
      B: 1.3,
      C: 1.15,
      D: 1,
      E: 0.85,
      F: 0.7,
    });
  });

  it('keeps the tier labels for each band', () => {
    expect(gradeForScore(1000).label).toBe('Dead centre');
    expect(gradeForScore(960).label).toBe('Dead centre');
    expect(gradeForScore(880).label).toBe('Scorching');
    expect(gradeForScore(800).label).toBe('Warm');
    expect(gradeForScore(700).label).toBe('Toasty');
    expect(gradeForScore(600).label).toBe('Lukewarm');
    expect(gradeForScore(500).label).toBe('Tepid');
    expect(gradeForScore(400).label).toBe('Chilly');
    expect(gradeForScore(100).label).toBe('Ice cold');
  });

  it('recognises only real tier strings', () => {
    expect(isGradeTier('S+')).toBe(true);
    expect(isGradeTier('F')).toBe(true);
    expect(isGradeTier('SS')).toBe(false);
    expect(isGradeTier('')).toBe(false);
    expect(isGradeTier(null)).toBe(false);
    expect(isGradeTier(3)).toBe(false);
  });
});

describe('gradeOrdinal', () => {
  it('orders F lowest and S+ highest', () => {
    expect(gradeOrdinal('F')).toBe(0);
    expect(gradeOrdinal('E')).toBe(1);
    expect(gradeOrdinal('D')).toBe(2);
    expect(gradeOrdinal('C')).toBe(3);
    expect(gradeOrdinal('B')).toBe(4);
    expect(gradeOrdinal('A')).toBe(5);
    expect(gradeOrdinal('S')).toBe(6);
    expect(gradeOrdinal('S+')).toBe(7);
  });
});

describe('gradeRun', () => {
  it('settles a perfect five-round run at 10,000', () => {
    expect(gradeRun(5000, 5)).toEqual({
      baseTotal: 5000,
      roundsPlayed: 5,
      averageBase: 1000,
      tier: 'S+',
      label: 'Dead centre',
      multiplier: 2,
      finalTotal: 10000,
      completed: true,
    });
  });

  it('applies each tier multiplier once to the whole run total', () => {
    const cases: Array<[number, GradeTier, number]> = [
      [4250, 'S', 7438],
      [3750, 'A', 5625],
      [4010, 'A', 6015],
      [3250, 'B', 4225],
      [2750, 'C', 3163],
      [2500, 'D', 2500],
      [2000, 'E', 1700],
      [1250, 'F', 875],
    ];
    for (const [baseTotal, tier, finalTotal] of cases) {
      const settled = gradeRun(baseTotal, 5);
      expect(settled.tier, `base ${baseTotal}`).toBe(tier);
      expect(settled.finalTotal, `base ${baseTotal}`).toBe(finalTotal);
      expect(settled.completed).toBe(true);
    }
  });

  it('treats a 550-per-round average as C and a 550 run total as F', () => {
    const average550 = gradeRun(2750, 5);
    expect(average550.averageBase).toBe(550);
    expect(average550.tier).toBe('C');
    expect(average550.finalTotal).toBe(3163);

    const total550 = gradeRun(550, 5);
    expect(total550.averageBase).toBe(110);
    expect(total550.tier).toBe('F');
    expect(total550.finalTotal).toBe(385);
  });

  it('makes the tier boundary dramatic: one point of base total crosses it', () => {
    // 4249 / 5 = 849.8, still A even though the rounded average shows 850.
    const justBelow = gradeRun(4249, 5);
    expect(justBelow.tier).toBe('A');
    expect(justBelow.finalTotal).toBe(6374);
    const boundary = gradeRun(4250, 5);
    expect(boundary.tier).toBe('S');
    expect(boundary.finalTotal).toBe(7438);
  });

  it('settles early-ended runs with the multiplier but does not count them as completed', () => {
    const twoRounds = gradeRun(1600, 2);
    expect(twoRounds).toEqual({
      baseTotal: 1600,
      roundsPlayed: 2,
      averageBase: 800,
      tier: 'A',
      label: 'Warm',
      multiplier: 1.5,
      finalTotal: 2400,
      completed: false,
    });

    const onePerfect = gradeRun(1000, 1);
    expect(onePerfect.tier).toBe('S+');
    expect(onePerfect.finalTotal).toBe(2000);
    expect(onePerfect.completed).toBe(false);

    const badStart = gradeRun(200, 1);
    expect(badStart.tier).toBe('F');
    expect(badStart.finalTotal).toBe(140);
    expect(badStart.completed).toBe(false);
  });

  it('settles an empty run at zero with no tier', () => {
    const empty = gradeRun(0, 0);
    expect(empty.tier).toBeNull();
    expect(empty.finalTotal).toBe(0);
    expect(empty.multiplier).toBe(1);
    expect(empty.completed).toBe(false);
  });

  it('grades over a varying run length from the average, not the total', () => {
    // Three rounds at 900 each → average 900 → S even though the total is only 2700.
    const three = gradeRun(2700, 3);
    expect(three.averageBase).toBe(900);
    expect(three.tier).toBe('S');
    expect(three.finalTotal).toBe(4725);
    expect(three.completed).toBe(false);
  });
});

describe('formatMultiplier', () => {
  it('trims trailing zeros', () => {
    expect(formatMultiplier(2)).toBe('×2');
    expect(formatMultiplier(1.75)).toBe('×1.75');
    expect(formatMultiplier(1.5)).toBe('×1.5');
    expect(formatMultiplier(1.3)).toBe('×1.3');
    expect(formatMultiplier(1.15)).toBe('×1.15');
    expect(formatMultiplier(1)).toBe('×1');
    expect(formatMultiplier(0.85)).toBe('×0.85');
    expect(formatMultiplier(0.7)).toBe('×0.7');
  });
});
