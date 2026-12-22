// Tabs are compressed and encrypted here, before they leave the computer. The
// work factor is fixed in the code: the host must not be able to lower it.
const ITERATIONS = 600_000;
const PROOF = "worktabs";

const toBase64 = (bytes) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
};
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

const pipe = async (bytes, transform) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer());

const importKey = (key) =>
  crypto.subtle.importKey("raw", fromBase64(key), "AES-GCM", false, ["encrypt", "decrypt"]);

export const newSalt = () => toBase64(crypto.getRandomValues(new Uint8Array(16)));

export async function deriveKey(passphrase, salt) {
  const material = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: fromBase64(salt), iterations: ITERATIONS },
    material, 256);
  return toBase64(new Uint8Array(bits));
}

// `name` is the file the text belongs in; it cannot be read under another one.
export async function encrypt(key, name, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = await pipe(
    new TextEncoder().encode(JSON.stringify(value)), new CompressionStream("gzip"));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(name) },
    await importKey(key), plain));
  const bytes = new Uint8Array(iv.length + sealed.length);
  bytes.set(iv);
  bytes.set(sealed, iv.length);
  return toBase64(bytes);
}

export async function decrypt(key, name, text) {
  const bytes = fromBase64(text);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: new TextEncoder().encode(name) },
    await importKey(key), bytes.subarray(12));
  return JSON.parse(new TextDecoder().decode(
    await pipe(new Uint8Array(plain), new DecompressionStream("gzip"))));
}

// Hands the token to another computer. Without the passphrase the code is of no
// use, so it may travel by mail or chat.
const CODE = "worktabs-";

export const isCode = (text) => text.startsWith(CODE);

export const makeCode = async (key, salt, token) =>
{
  const text = `${salt}.${await encrypt(key, CODE, { token })}`;
  return `${CODE}${text.length}.${text}`;
};

// Whether nothing was cut off on the way.
export function isWhole(code) {
  const [, length, text] = code.match(/^worktabs-(\d+)\.(.*)$/) || [];
  return text?.length === Number(length);
}

// Returns the token, or null if the passphrase is another one.
export async function openCode(passphrase, code) {
  try {
    const [salt, sealed] = code.slice(CODE.length).split(".").slice(1);
    return (await decrypt(await deriveKey(passphrase, salt), CODE, sealed)).token;
  } catch {
    return null;
  }
}

export const makeProof = (key) => encrypt(key, PROOF, PROOF);

export async function checkProof(key, proof) {
  try {
    return (await decrypt(key, PROOF, proof)) === PROOF;
  } catch {
    return false;
  }
}
