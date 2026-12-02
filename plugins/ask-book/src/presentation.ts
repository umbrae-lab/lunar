/** Lines the selected passage shows before it offers to expand. */
export const PASSAGE_PREVIEW_LINES = 3;

// About three lines in a phone-width drawer; wide characters take two units.
const PREVIEW_WIDTH_UNITS = 96;
const WIDE_CHARACTER = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u;

/** Whether a passage probably needs more than the preview lines. */
export function isLongPassage(text: string): boolean {
  const lines = text.split('\n');
  if (lines.length > PASSAGE_PREVIEW_LINES) return true;
  let units = 0;
  for (const character of text) {
    units += WIDE_CHARACTER.test(character) ? 2 : 1;
    if (units > PREVIEW_WIDTH_UNITS) return true;
  }
  return false;
}

/** The host name shown before sending, so the reader knows where the passage goes. */
export function providerHost(baseUrl: string): string {
  // React Native's URL implementation does not expose every component, so parse the authority directly.
  const authority = /^[a-z][a-z\d+.-]*:\/\/([^/?#]+)/i.exec(baseUrl.trim())?.[1];
  return authority?.slice(authority.lastIndexOf('@') + 1) || baseUrl;
}
