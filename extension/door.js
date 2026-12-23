// Lets a connected computer approve a new one, so that nobody has to copy a
// passphrase. It uses these items in Chrome sync:
//
//   door      { pub, priv } as JSON: a key pair shared by the connected computers,
//             with the private key encrypted with their data key
//   ask-<id>  { pub, name } as JSON: a join request with the new computer's public
//             key and its name, encrypted for the door
//   let-<id>  the reply, encrypted for the new computer: the data key and, if known,
//             the passphrase, or nothing if the request was declined
//
// The storage host can read these items but learns nothing from them. Someone who
// could also modify them might impersonate either side, but comparing the code makes
// that hard to do unnoticed. There is no further protection against this: with that
// level of access to a Google Account, an attacker could install any extension in
// its Chrome.
import { decrypt, digits, encrypt, importPublic, newPair, sharedKey } from "./crypto.js";

const parse = (text) => Object(JSON.parse(text));
const orNull = (promise) => promise.catch(() => null); // the stored data may be invalid

const between = (priv, pub, door, asker) => sharedKey(priv, pub, `worktabs door ${door} ${asker}`);

export const codeOf = (door, asker) => digits(asker, door);

export async function makeDoor(key) {
  const { pub, priv } = await newPair();
  return JSON.stringify({ pub, priv: await encrypt(key, `door ${pub}`, priv) });
}

// For connected computers. Returns null if the door doesn't belong to them.
export const openDoor = (key, text) => orNull((async () => {
  const { pub, priv } = parse(text);
  return { pub, priv: await decrypt(key, `door ${pub}`, priv) };
})());

// For new computers. Returns the door's public key, or null if there is no door.
export const findDoor = (text) => orNull((async () => {
  const { pub } = parse(text);
  await importPublic(pub);
  return pub;
})());

// Takes the new computer's own record of its request: { id, name, pub, priv, door }.
export async function makeRequest({ id, name, pub, priv, door }) {
  return JSON.stringify({ pub, name: await encrypt(await between(priv, door, door, pub), `ask-${id}`, name) });
}

export const readRequest = (door, id, text) => orNull((async () => {
  const { pub, name: sealed } = parse(text);
  const name = await decrypt(await between(door.priv, pub, door.pub, pub), `ask-${id}`, sealed);
  return typeof name === "string" && name.trim() ? { pub, name: name.trim().slice(0, 40) } : null;
})());

export const makeReply = async (door, { id, pub }, answer) =>
  encrypt(await between(door.priv, pub, door.pub, pub), `let-${id}`, answer);

export const readReply = ({ id, pub, priv, door }, text) => orNull((async () =>
  Object(await decrypt(await between(priv, door, door, pub), `let-${id}`, text)))());
