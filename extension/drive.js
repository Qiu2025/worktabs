// Transfers files between computers through the app data folder of the user's own
// Google Drive, which only this extension can access. Each file is encrypted here
// with its own key. The key is stored in the synced notes and never sent to Google
// Drive.
import { SyncError } from "./errors.js";
import { importKey } from "./crypto.js";

const API = "https://www.googleapis.com";
export const MAX_BYTES = 1e9;
const PIECE = 4 * 1024 * 1024; // encrypted size; Drive requires multiples of 256 KB
const TAG = 16; // bytes that encryption adds to each piece
const MAX_TRIES = 5;
const PIECE_WAIT_MS = 5 * 60 * 1000;

const PLAIN = PIECE - TAG;
const countPieces = (size) => Math.max(1, Math.ceil(size / PLAIN));
const sealedSize = (size) => size + TAG * countPieces(size);

// The nonce contains the piece's index and whether it is the last one, so missing,
// reordered or truncated pieces are detected.
function nonce(index, last) {
  const bytes = new Uint8Array(12);
  bytes[0] = last ? 1 : 0;
  new DataView(bytes.buffer).setUint32(8, index);
  return bytes;
}

async function failure(response) {
  const reason = await response.json().then(({ error }) => error.errors[0].reason).catch(() => "");
  if (response.status === 401) return new SyncError("driveAuth");
  if (response.status === 404) return new SyncError("driveGone");
  if (reason === "storageQuotaExceeded") return new SyncError("driveFull");
  // Rate limiting or a server error, so try again later.
  if (response.status === 429 || response.status >= 500 || /rateLimit/i.test(reason)) return new SyncError("driveOffline");
  console.warn("Google Drive", response.status, reason);
  return new SyncError("driveAuth");
}

const request = (address, options) => fetch(address, {
  credentials: "omit", signal: AbortSignal.timeout(PIECE_WAIT_MS), ...options,
}).catch(() => { throw new SyncError("driveOffline"); });

// `getToken` returns an access token. If it is given a token that no longer works,
// it returns a new one.
async function call(getToken, path, options = {}) {
  let token = await getToken();
  for (let again = true; ; again = false) {
    const response = await request(API + path, {
      ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` },
    });
    if (response.ok) return response;
    if (response.status !== 401 || !again) throw await failure(response);
    token = await getToken(token);
  }
}

// Uploads a file and returns its Drive id. `progress` is called with the number of
// bytes uploaded. Resumes after a broken connection.
export async function upload(getToken, blob, key, progress) {
  const cipher = await importKey(key);
  const total = sealedSize(blob.size);
  const last = countPieces(blob.size) - 1;
  const { headers } = await call(getToken, "/upload/drive/v3/files?uploadType=resumable&fields=id", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Upload-Content-Length": String(total) },
    body: JSON.stringify({ name: "file", parents: ["appDataFolder"] }),
  });
  const session = headers.get("Location");
  const put = (range, body) => request(session, { method: "PUT", headers: { "Content-Range": range }, body });

  let at = 0;
  for (let failed = 0; ;) {
    const index = Math.floor(at / PIECE);
    const plain = await blob.slice(index * PLAIN, (index + 1) * PLAIN).arrayBuffer();
    const sealed = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce(index, index === last) }, cipher, plain)).subarray(at % PIECE);
    const response = await put(`bytes ${at}-${at + sealed.length - 1}/${total}`, sealed).catch((error) => error);
    if (response.ok) return (await response.json()).id;
    let answer = response;
    if (response instanceof Error || response.status >= 500) {
      if (++failed > MAX_TRIES) throw new SyncError("driveOffline");
      await new Promise((done) => setTimeout(done, 500 * 2 ** failed));
      answer = await put(`bytes */${total}`).catch(() => null); // ask how much has arrived
      if (!answer || answer.status >= 500) continue;
      if (answer.ok) return (await answer.json()).id;
    }
    if (answer.status !== 308) throw await failure(answer);
    const [, end] = /-(\d+)$/.exec(answer.headers.get("Range")) || [];
    const next = end === undefined ? 0 : Number(end) + 1;
    if (next > at) failed = 0;
    else if (answer === response && ++failed > MAX_TRIES) throw new SyncError("driveOffline");
    at = next;
    await progress(Math.min(blob.size, at));
  }
}

// Downloads and decrypts a file.
export async function download(getToken, { id, key, size }, progress) {
  const cipher = await importKey(key);
  const { body } = await call(getToken, `/drive/v3/files/${encodeURIComponent(id)}?alt=media`);
  const reader = body.getReader();
  const count = countPieces(size);
  const parts = [];
  let left = new Uint8Array();
  for (let index = 0; index < count; index++) {
    const last = index === count - 1;
    const sealed = new Uint8Array(last ? sealedSize(size) - index * PIECE : PIECE);
    for (let at = 0; at < sealed.length;) {
      if (!left.length) {
        const { done, value } = await reader.read().catch(() => { throw new SyncError("driveOffline"); });
        if (done) throw new SyncError("driveOffline");
        left = value;
      }
      const taken = left.subarray(0, sealed.length - at);
      sealed.set(taken, at);
      at += taken.length;
      left = left.subarray(taken.length);
    }
    parts.push(new Blob([await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce(index, last) }, cipher, sealed)
      .catch(() => { throw new SyncError("driveDamaged"); })]));
    await progress(Math.min(size, (index + 1) * PLAIN));
  }
  return new Blob(parts);
}

// Lists the stored files with their age, based on Google's clock.
export async function listAges(getToken) {
  const response = await call(getToken,
    "/drive/v3/files?spaces=appDataFolder&pageSize=1000&fields=files(id,createdTime)");
  const now = Date.parse(response.headers.get("Date")) || Date.now();
  return (await response.json()).files.map(({ id, createdTime }) => ({ id, age: now - Date.parse(createdTime) }));
}

export const remove = (getToken, id) =>
  call(getToken, `/drive/v3/files/${encodeURIComponent(id)}`, { method: "DELETE" })
    .catch((error) => { if (error.code !== "driveGone") throw error; });
