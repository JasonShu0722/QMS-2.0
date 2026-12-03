export const qmsLoadingGlyphs = [
  ['01110', '10001', '10001', '10001', '10101', '10011', '01111'],
  ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
].map(glyph => [...glyph.join('')]);

export function qmsLoadingDelay(letter: number, index: number) {
  return `${(letter * 7 + index % 5) * 55 - 2000}ms`;
}
