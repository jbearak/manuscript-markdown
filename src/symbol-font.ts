// The Symbol font's characters as Unicode, from its code 0x20 on, after
// Adobe's mapping, \0 where it has none
const SYMBOL_FONT = (
  ' !∀#∃%&∋()∗+,−./' +
  '0123456789:;<=>?' +
  '≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟ' +
  'ΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_' +
  '‾αβχδεφγηιϕκλμνο' +
  'πθρστυϖωξψζ{|}∼\0' +
  '\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0' +
  '\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0' +
  '€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓' +
  '°±″≥×∝∂•÷≠≡≈…⏐⎯↵' +
  'ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉' +
  '∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓' +
  '◊⟨®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪' +
  '\0⟩∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭\0'
);

/** The character a w:sym shows, which Word writes for one picked from the
 *  Symbol font, as Unicode, from the font's code, `char`, or undefined for
 *  another font's, as Wingdings, which Unicode doesn't hold */
export function symbolFontCharacter(font: string, char: string): string | undefined {
  if (font.toLowerCase() !== 'symbol') return undefined;
  // In the font's private-use range, at 0xF020, or as the code alone
  const code = parseInt(char, 16) & 0xFF;
  const character = SYMBOL_FONT[code - 0x20];
  return character && character !== '\0' ? character : undefined;
}
