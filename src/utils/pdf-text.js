import { createElement as h } from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Font, Text } from '@react-pdf/renderer';
import { env } from '../config/env.js';

/** Text and logo helpers shared by every PDF the server makes. */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Helvetica has no Bangla letters. Text is split by script, and Bangla runs use
// this bundled font (SIL Open Font License, see assets/fonts/OFL.txt).
const BANGLA_FONT = 'NotoSansBengali';
export const BANGLA_FONT_FILES = Object.freeze({
  regular: path.join(ROOT, 'assets/fonts/NotoSansBengali-Regular.ttf'),
  bold: path.join(ROOT, 'assets/fonts/NotoSansBengali-Bold.ttf'),
});
Font.register({
  family: BANGLA_FONT,
  fonts: [
    { src: BANGLA_FONT_FILES.regular, fontWeight: 400 },
    { src: BANGLA_FONT_FILES.bold, fontWeight: 700 },
  ],
});
// Never hyphenate names or titles.
Font.registerHyphenationCallback((word) => [word]);

/**
 * @react-pdf (4.9) drops glyph offsets, which puts attached letter forms
 * (e.g. the ra-phala in "প্র") under the wrong letter. Advances are drawn
 * correctly, so express each sideways offset as advances around the glyph:
 * same picture, same total width. The tiny vertical offsets are ignored.
 */
function offsetsToAdvances(font) {
  const layout = font.layout.bind(font);
  font.layout = (...args) => {
    const run = layout(...args);
    // Copy: the layout engine may share position objects between calls.
    const positions = run.positions.map((position) => ({ ...position }));
    for (let i = 1; i < positions.length; i += 1) {
      const offset = positions[i].xOffset;
      if (!offset) continue;
      positions[i - 1].xAdvance += offset;
      positions[i].xAdvance -= offset;
      positions[i].xOffset = 0;
    }
    run.positions = positions;
    return run;
  };
}

let banglaFontReady = null;
export function prepareBanglaFont() {
  banglaFontReady ??= Promise.all(
    [400, 700].map(async (fontWeight) => {
      const descriptor = { fontFamily: BANGLA_FONT, fontWeight };
      await Font.load(descriptor);
      offsetsToAdvances(Font.getFont(descriptor).data);
    }),
  );
  return banglaFontReady;
}

// A Bangla run: Bangla letters plus joiners, dandas and the spaces between them.
const BANGLA_CHARS = '(?:[\\u0980-\\u09FF\\u0964\\u0965]|\\u200C|\\u200D)+';
export const BANGLA_RUN = new RegExp(`(${BANGLA_CHARS}(?:\\s+${BANGLA_CHARS})*)`);

/** Children for a <Text>, with Bangla runs set in the Bangla font. */
export function scriptRuns(value, { bold = false } = {}) {
  return String(value)
    .split(BANGLA_RUN)
    .filter(Boolean)
    .map((part, index) =>
      BANGLA_RUN.test(part)
        ? h(Text, { key: index, style: { fontFamily: BANGLA_FONT, fontWeight: bold ? 700 : 400 } }, part)
        : part,
    );
}

/** The university logo as PNG bytes, or null when the file is missing. */
export function loadLogo() {
  const candidates = [
    env.CERTIFICATE_LOGO_PATH,
    path.join(ROOT, 'KYAU Logo.png'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      return readFileSync(candidate);
    } catch {
      // Try the next candidate; a missing logo is not fatal.
    }
  }
  return null;
}
