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

export const importKey = (key) =>
  crypto.subtle.importKey("raw", fromBase64(key), "AES-GCM", false, ["encrypt", "decrypt"]);

export const newKey = () => toBase64(crypto.getRandomValues(new Uint8Array(32)));

export const newSalt = () => toBase64(crypto.getRandomValues(new Uint8Array(16)));

export async function deriveKey(passphrase, salt) {
  const material = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: fromBase64(salt), iterations: ITERATIONS },
    material, 256);
  return toBase64(new Uint8Array(bits));
}

const CURVE = { name: "ECDH", namedCurve: "P-256" };

// Two keys that belong together. `pub` may be known to anyone.
export async function newPair() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
  const text = async (format, key) => toBase64(new Uint8Array(await crypto.subtle.exportKey(format, key)));
  return { pub: await text("raw", publicKey), priv: await text("pkcs8", privateKey) };
}

export const importPublic = (pub) => crypto.subtle.importKey("raw", fromBase64(pub), CURVE, false, []);

// The key that only the owners of two pairs can make, each from the private half
// of their own and the public one of the other. `use` keeps keys for different
// uses apart.
export async function sharedKey(priv, pub, use) {
  const own = await crypto.subtle.importKey("pkcs8", fromBase64(priv), CURVE, false, ["deriveBits"]);
  const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: await importPublic(pub) }, own, 256);
  const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return toBase64(new Uint8Array(await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: new TextEncoder().encode(use) },
    material, 256)));
}

// Six digits by which a person recognises two public keys. They are slow to
// make, so that others with the same digits cannot be searched for quickly.
export async function digits(pub, other) {
  const bytes = fromBase64(await deriveKey(pub, other));
  return String(new DataView(bytes.buffer).getUint32(0) % 1_000_000).padStart(6, "0");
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

// Text of a random length, to go in with data. Compressed together with the other
// tabs, the address a page gives itself makes a file smaller the more it is like
// theirs. Whoever sees the size must not be able to tell.
export const padding = () => {
  const [length, ...bytes] = crypto.getRandomValues(new Uint8Array(193));
  return toBase64(Uint8Array.from(bytes)).slice(0, length);
};

export const makeProof = (key) => encrypt(key, PROOF, PROOF);

export async function checkProof(key, proof) {
  try {
    return (await decrypt(key, PROOF, proof)) === PROOF;
  } catch {
    return false;
  }
}
