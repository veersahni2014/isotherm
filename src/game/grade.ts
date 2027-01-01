import { MAX_ROUNDS } from './run';

export type GradeTier = 'S+' | 'S' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface GradeDefinition {
  tier: GradeTier;
  /** Lowest whole-point score (0–1,000 scale) in this tier. */
  min: number;
  /** Multiplier applied once to the whole run's base total at settlement. */
  multiplier: number;
  label: string;
  note: string;
}

/** Ordered best first. Tiers are lower-bound inclusive. */
export const GRADES: readonly GradeDefinition[] = [
  {
    tier: 'S+',
    min: 950,
    multiplier: 2,
    label: 'Dead centre',
    note: 'Practically perfect — the isotherm bent for you.',
  },
  {
    tier: 'S',
    min: 850,
    multiplier: 1.75,
    label: 'Scorching',
    note: 'You read the planet like a thermometer.',
  },
  {
    tier: 'A',
    min: 750,
    multiplier: 1.5,
    label: 'Warm',
    note: 'A strong read. The next one is within reach.',
  },
  {
    tier: 'B',
    min: 650,
    multiplier: 1.3,
    label: 'Toasty',
    note: 'Dialled in. A little more and the top tiers open up.',
  },
  {
    tier: 'C',
    min: 550,
    multiplier: 1.15,
    label: 'Lukewarm',
    note: 'Not far off. The heatmap will show you the way.',
  },
  {
    tier: 'D',
    min: 450,
    multiplier: 1,
    label: 'Tepid',
    note: 'Halfway there — tighten the read and the run climbs.',
  },
  {
    tier: 'E',
    min: 300,
    multiplier: 0.85,
    label: 'Chilly',
    note: 'A little off the isotherm — adjust and go again.',
  },
  {
    tier: 'F',
    min: 0,
    multiplier: 0.7,
    label: 'Ice cold',
    note: 'Every forecast starts somewhere. Yours starts here.',
  },
];

const SCORE_MAX = 1000;

export function isGradeTier(value: unknown): value is GradeTier {
  return typeof value === 'string' && GRADES.some((grade) => grade.tier === value);
}

/** The tier a 0–1,000 base score falls in. Out-of-range scores clamp to F…S+. */
export function gradeForScore(score: number): GradeDefinition {
  const clamped = Number.isFinite(score) ? Math.max(0, Math.min(SCORE_MAX, score)) : 0;
  return GRADES.find((grade) => clamped >= grade.min) ?? GRADES[GRADES.length - 1];
}

/** F = 0 … S+ = 7, for comparing how good two letter grades are. */
export function gradeOrdinal(tier: GradeTier): number {
  const index = GRADES.findIndex((grade) => grade.tier === tier);
  return index < 0 ? 0 : GRADES.length - 1 - index;
}

export interface RunSettlement {
  /** Sum of the rounds' base scores (each 0–1,000). */
  baseTotal: number;
  roundsPlayed: number;
  /** The rounded average base score per round played (for display). */
  averageBase: number;
  /** Null when no rounds were played. */
  tier: GradeTier | null;
  label: string | null;
  /** Multiplier the run's tier applies to the whole base total. */
  multiplier: number;
  /** baseTotal × multiplier, rounded once at the end of the run. */
  finalTotal: number;
  /** True only when all five rounds were played; only completed runs earn a letter. */
  completed: boolean;
}

/**
 * Settle a run's score. The tier comes from the average base score across the
 * rounds played (so 850 average is S on any run length), and its multiplier is
 * applied once to the whole base total. A run with no rounds played settles at
 * zero with no tier.
 */
export function gradeRun(baseTotal: number, roundsPlayed: number): RunSettlement {
  const rounds = Number.isFinite(roundsPlayed) ? Math.max(0, Math.floor(roundsPlayed)) : 0;
  const base = Number.isFinite(baseTotal) ? Math.max(0, Math.round(baseTotal)) : 0;
  const completed = rounds >= MAX_ROUNDS;

  if (rounds === 0) {
    return {
      baseTotal: base,
      roundsPlayed: 0,
      averageBase: 0,
      tier: null,
      label: null,
      multiplier: 1,
      finalTotal: 0,
      completed: false,
    };
  }

  // Compare the unrounded average against the tier floor without dividing:
  // base / rounds >= min  ⇔  base >= min × rounds.
  const grade = GRADES.find((entry) => base >= entry.min * rounds) ?? GRADES[GRADES.length - 1];
  // Work in hundredths so half-up rounding is exact (2750 × 1.15 = 3162.5 → 3163,
  // not 3162 from floating-point error).
  const multiplierPercent = Math.round(grade.multiplier * 100);

  return {
    baseTotal: base,
    roundsPlayed: rounds,
    averageBase: Math.min(SCORE_MAX, Math.round(base / rounds)),
    tier: grade.tier,
    label: grade.label,
    multiplier: grade.multiplier,
    finalTotal: Math.round((base * multiplierPercent) / 100),
    completed,
  };
}

/** "×2", "×1.75", "×1.5", "×1" — trailing zeros trimmed. */
export function formatMultiplier(multiplier: number): string {
  return `×${Number(multiplier.toFixed(2))}`;
}

export function formatPoints(value: number): string {
  return value.toLocaleString('en-US');
}
