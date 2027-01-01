export interface RoundRating {
  label: string;
  note: string;
}

export function ratingForScore(score: number): RoundRating {
  if (score >= 960) return { label: 'Dead centre', note: 'Practically perfect — the isotherm bent for you.' };
  if (score >= 850) return { label: 'Scorching', note: 'You read the planet like a thermometer.' };
  if (score >= 700) return { label: 'Warm', note: 'A strong read. The next one is within reach.' };
  if (score >= 500) return { label: 'Lukewarm', note: 'Not far off. The heatmap will show you the way.' };
  if (score >= 250) return { label: 'Chilly', note: 'A little off the isotherm — adjust and go again.' };
  return { label: 'Ice cold', note: 'Every forecast starts somewhere. Yours starts here.' };
}

export function formatPoints(value: number): string {
  return value.toLocaleString('en-US');
}
