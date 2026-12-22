const LETTERS = "abcdefghijkmnpqrstuvwxyz23456789"; // without those easily mistaken

// 100 random bits.
export const generate = () =>
  [...crypto.getRandomValues(new Uint8Array(20))].map((byte) => LETTERS[byte % LETTERS.length])
    .join("").match(/.{5}/g).join("-");

// Whether it was made here. One that a person chose may be in use elsewhere too.
export const isGenerated = (text) => new RegExp(`^(?:[${LETTERS}]{5}-){3}[${LETTERS}]{5}$`).test(text);
