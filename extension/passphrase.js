const LETTERS = "abcdefghijkmnpqrstuvwxyz23456789"; // without characters that look alike

// Generates 100 random bits.
export const generate = () =>
  [...crypto.getRandomValues(new Uint8Array(20))].map((byte) => LETTERS[byte % LETTERS.length])
    .join("").match(/.{5}/g).join("-");
