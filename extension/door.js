// How a computer lets another one in, so that nobody has to copy a passphrase.
// These items in Chrome sync carry it:
//
//   door      { pub, priv } as JSON: a pair of keys of those that are connected,
//             the private one encrypted with their key
//   ask-<id>  { pub, name } as JSON: who wants in, with a key pair of its own and
//             its name encrypted for the door
//   let-<id>  the answer, encrypted for the one who asked: their key, and the
//             passphrase if it is known, or nothing if it was turned away
//
// Whoever hosts the storage can read all of it and learns nothing from it. Someone
// who could also change it might take the place of either side, which the code
// makes hard to do unseen. No more is done about that: with such access to a
// Google account they could make its Chrome install any extension.
import { decrypt, digits, encrypt, importPublic, newPair, sharedKey } from "./crypto.js";

const parse = (text) => Object(JSON.parse(text));
const orNull = (promise) => promise.catch(() => null); // anyone may have written anything

const between = (priv, pub, door, asker) => sharedKey(priv, pub, `worktabs door ${door} ${asker}`);

export const codeOf = (door, asker) => digits(asker, door);

export async function makeDoor(key) {
  const { pub, priv } = await newPair();
  return JSON.stringify({ pub, priv: await encrypt(key, `door ${pub}`, priv) });
}

// For those that are connected. Returns null if it is not theirs.
export const openDoor = (key, text) => orNull((async () => {
  const { pub, priv } = parse(text);
  return { pub, priv: await decrypt(key, `door ${pub}`, priv) };
})());

// For those that are not. Returns its public key, or null if there is no door.
export const findDoor = (text) => orNull((async () => {
  const { pub } = parse(text);
  await importPublic(pub);
  return pub;
})());

// `asker` is what the one who asks keeps: { id, name, pub, priv, door }.
export async function makeAsk({ id, name, pub, priv, door }) {
  return JSON.stringify({ pub, name: await encrypt(await between(priv, door, door, pub), `ask-${id}`, name) });
}

export const readAsk = (door, id, text) => orNull((async () => {
  const { pub, name: sealed } = parse(text);
  const name = await decrypt(await between(door.priv, pub, door.pub, pub), `ask-${id}`, sealed);
  return typeof name === "string" && name.trim() ? { pub, name: name.trim().slice(0, 40) } : null;
})());

export const makeLet = async (door, { id, pub }, answer) =>
  encrypt(await between(door.priv, pub, door.pub, pub), `let-${id}`, answer);

export const readLet = ({ id, pub, priv, door }, text) => orNull((async () =>
  Object(await decrypt(await between(priv, door, door, pub), `let-${id}`, text)))());
