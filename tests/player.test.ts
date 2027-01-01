import { describe, expect, it } from 'vitest';
import { MAX_PLAYER_NAME_LENGTH, normalizePlayerName } from '../src/game/player';

describe('player names', () => {
  it('trims, collapses whitespace and strips control characters', () => {
    expect(normalizePlayerName('  Veer   Sahni  ')).toBe('Veer Sahni');
    expect(normalizePlayerName('\tAda\nLovelace\u0000')).toBe('Ada Lovelace');
  });

  it('is empty when only whitespace was entered', () => {
    expect(normalizePlayerName('')).toBe('');
    expect(normalizePlayerName('   \t\n ')).toBe('');
  });

  it('caps the length and leaves room for non-Latin names', () => {
    expect(normalizePlayerName('a'.repeat(40))).toHaveLength(MAX_PLAYER_NAME_LENGTH);
    expect(normalizePlayerName('  ' + 'b'.repeat(17) + '   c')).toBe('b'.repeat(17));
    expect(normalizePlayerName('Zoë Ω')).toBe('Zoë Ω');
    expect(normalizePlayerName('山田 太郎')).toBe('山田 太郎');
  });

  it('keeps punctuation that players commonly use', () => {
    expect(normalizePlayerName("O'Neil-2")).toBe("O'Neil-2");
    expect(normalizePlayerName('a.b_c')).toBe('a.b_c');
  });
});
