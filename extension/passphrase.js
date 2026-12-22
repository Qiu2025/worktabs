export const STRONG = 12;

const KEYS = ["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm"];

// Whether two keys touch. Each row sits a little to the right of the one above.
function touch(a, b) {
  const [one, two] = [a, b].map((key) => {
    const row = KEYS.findIndex((keys) => key && keys.includes(key));
    return { row, column: KEYS[row]?.indexOf(key) };
  }).sort((x, y) => x.row - y.row);
  const [down, right] = [two.row - one.row, two.column - one.column];
  return one.row >= 0 && (down ? down === 1 && (right === 0 || right === -1) : Math.abs(right) === 1);
}

// How many characters are hard to guess. Nothing counts that repeats, whether a
// character or what was typed before, or that goes on along the alphabet or the
// keyboard. Digits count for half, and characters of large scripts for two.
export function strength(text) {
  let total = 0;
  let previous = "";
  let along = false; // the last step was to a key next to the one before
  const pairs = new Set();
  for (const character of text.toLowerCase()) {
    const code = character.codePointAt(0);
    const next = touch(previous, character);
    const known = pairs.has(previous + character) || (along && next) ||
      (previous && Math.abs(code - previous.codePointAt(0)) <= 1);
    if (!known) total += /\d/.test(character) ? 0.5 : code > 0x2e80 ? 2 : 1;
    pairs.add(previous + character);
    along = next;
    previous = character;
  }
  return total;
}

// 100 random bits, without characters that are easily mistaken.
export function generate() {
  const letters = "abcdefghijkmnpqrstuvwxyz23456789";
  const text = [...crypto.getRandomValues(new Uint8Array(20))]
    .map((byte) => letters[byte % letters.length]).join("");
  const passphrase = text.match(/.{5}/g).join("-");
  return strength(passphrase) < STRONG ? generate() : passphrase; // once in 100,000 times
}
