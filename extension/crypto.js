// Data is compressed and encrypted here before it leaves the computer. The iteration
// count is hard-coded so that the storage host can't lower it.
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

// Creates a key pair. `pub` can be shared with anyone.
export async function newPair() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
  const text = async (format, key) => toBase64(new Uint8Array(await crypto.subtle.exportKey(format, key)));
  return { pub: await text("raw", publicKey), priv: await text("pkcs8", privateKey) };
}

export const importPublic = (pub) => crypto.subtle.importKey("raw", fromBase64(pub), CURVE, false, []);

// Derives a key that only the owners of the two key pairs can compute, each from
// their own private key and the other's public key. `use` separates keys for
// different purposes.
export async function sharedKey(priv, pub, use) {
  const own = await crypto.subtle.importKey("pkcs8", fromBase64(priv), CURVE, false, ["deriveBits"]);
  const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: await importPublic(pub) }, own, 256);
  const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return toBase64(new Uint8Array(await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: new TextEncoder().encode(use) },
    material, 256)));
}

// Six digits for comparing two public keys by eye. They are slow to compute, which
// makes it hard to search for other keys with the same digits.
export async function digits(pub, other) {
  const bytes = fromBase64(await deriveKey(pub, other));
  return String(new DataView(bytes.buffer).getUint32(0) % 1_000_000).padStart(6, "0");
}

// `name` is the file the text belongs to. The text can't be decrypted under another
// name.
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

// Random-length padding that is stored with the data. Without it, a page could
// choose an address similar to the user's other tabs and learn from the compressed
// size whether it matched.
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
