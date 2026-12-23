// Lets a connected computer approve a new one, so that nobody has to copy a
// passphrase. It uses these items in Chrome sync:
//
//   joinKey       { pub, priv } as JSON: a key pair shared by the connected
//                 computers, with the private key encrypted with their data key
//   request-<id>  { pub, name } as JSON: the new computer's public key and its name,
//                 encrypted for the join key
//   reply-<id>    the reply, encrypted for the new computer: the data key and, if
//                 known, the passphrase, or nothing if the request was declined
//
// The storage host can read these items but learns nothing from them. Someone who
// could also modify them might impersonate either side, but comparing the code makes
// that hard to do unnoticed. There is no further protection against this: with that
// level of access to a Google Account, an attacker could install any extension in
// its Chrome.
import { decrypt, digits, encrypt, importPublic, newPair, sharedKey } from "./crypto.js";

const parse = (text) => Object(JSON.parse(text));
const orNull = (promise) => promise.catch(() => null); // the stored data may be invalid

const between = (priv, pub, joinKey, asker) => sharedKey(priv, pub, `worktabs approval ${joinKey} ${asker}`);

export const codeOf = (joinKey, asker) => digits(asker, joinKey);

export async function makeJoinKey(key) {
  const { pub, priv } = await newPair();
  return JSON.stringify({ pub, priv: await encrypt(key, `join key ${pub}`, priv) });
}

// For connected computers. Returns null if the join key doesn't belong to them.
export const openJoinKey = (key, text) => orNull((async () => {
  const { pub, priv } = parse(text);
  return { pub, priv: await decrypt(key, `join key ${pub}`, priv) };
})());

// For new computers. Returns the public join key, or null if there is none.
export const findJoinKey = (text) => orNull((async () => {
  const { pub } = parse(text);
  await importPublic(pub);
  return pub;
})());

// Takes the new computer's own record of its request: { id, name, pub, priv,
// joinKey }.
export async function makeRequest({ id, name, pub, priv, joinKey }) {
  return JSON.stringify({ pub, name: await encrypt(await between(priv, joinKey, joinKey, pub), `request-${id}`, name) });
}

export const readRequest = (joinKey, id, text) => orNull((async () => {
  const { pub, name: sealed } = parse(text);
  const name = await decrypt(await between(joinKey.priv, pub, joinKey.pub, pub), `request-${id}`, sealed);
  return typeof name === "string" && name.trim() ? { pub, name: name.trim().slice(0, 40) } : null;
})());

export const makeReply = async (joinKey, { id, pub }, answer) =>
  encrypt(await between(joinKey.priv, pub, joinKey.pub, pub), `reply-${id}`, answer);

export const readReply = ({ id, pub, priv, joinKey }, text) => orNull((async () =>
  Object(await decrypt(await between(priv, joinKey, joinKey, pub), `reply-${id}`, text)))());
