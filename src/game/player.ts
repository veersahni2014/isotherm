export const MAX_PLAYER_NAME_LENGTH = 18;

/**
 * Trim, collapse whitespace, strip control characters and cap the length.
 * Keeps display names tidy without restricting scripts or punctuation.
 */
export function normalizePlayerName(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_PLAYER_NAME_LENGTH)
    .trim();
}
