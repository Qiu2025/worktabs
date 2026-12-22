export const STRONG = 12;

// How many characters are hard to guess. Repeats and runs such as 1234 count
// for nothing, digits for half, and characters of large scripts for two.
export function strength(text) {
  let total = 0;
  let previous = -9;
  for (const character of text.toLowerCase()) {
    const code = character.codePointAt(0);
    if (Math.abs(code - previous) > 1) {
      total += /\d/.test(character) ? 0.5 : code > 0x2e80 ? 2 : 1;
    }
    previous = code;
  }
  return total;
}

// 100 random bits, without characters that are easily mistaken.
export function generate() {
  const letters = "abcdefghijkmnpqrstuvwxyz23456789";
  const text = [...crypto.getRandomValues(new Uint8Array(20))]
    .map((byte) => letters[byte % letters.length]).join("");
  return text.match(/.{5}/g).join("-");
}
