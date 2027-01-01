export interface RoundRating {
  label: string;
  note: string;
}

/**
 * Labels for the temperature-only 1,000-point scale
 * (gap 0 = 1000, gap 3 = 880, gap 7 = 720, gap 12 = 520, gap 18 = 280).
 */
export function ratingForScore(score: number): RoundRating {
  if (score >= 1000) return { label: 'Dead centre', note: 'An exact match — the isotherm bent for you.' };
  if (score >= 880) return { label: 'Scorching', note: 'You read the planet like a thermometer.' };
  if (score >= 720) return { label: 'Warm', note: 'A strong read. The next one is within reach.' };
  if (score >= 520) return { label: 'Lukewarm', note: 'Not far off. The heatmap will show you the way.' };
  if (score >= 280) return { label: 'Chilly', note: 'A little off the isotherm — adjust and go again.' };
  return { label: 'Ice cold', note: 'Every forecast starts somewhere. Yours starts here.' };
}

export function formatPoints(value: number): string {
  return value.toLocaleString('en-US');
}
