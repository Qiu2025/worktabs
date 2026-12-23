const LETTERS = "abcdefghijkmnpqrstuvwxyz23456789"; // without characters that look alike

// Generates 100 random bits.
export const generate = () =>
  [...crypto.getRandomValues(new Uint8Array(20))].map((byte) => LETTERS[byte % LETTERS.length])
    .join("").match(/.{5}/g).join("-");

// Whether a passphrase was generated here. One chosen by the user might also be used
// elsewhere.
export const isGenerated = (text) => new RegExp(`^(?:[${LETTERS}]{5}-){3}[${LETTERS}]{5}$`).test(text);
