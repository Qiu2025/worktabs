// Storage in a secret gist of the user's own GitHub account. Each computer
// writes only its own file, so two computers never overwrite each other.
const API = "https://api.github.com";
const INDEX = "worktabs.json";
const HOUR_MS = 60 * 60 * 1000;

// GitHub keeps every past version of a gist, which would add up to a record of
// everything ever opened. Moving to a new gist leaves that behind.
const RENEW_AFTER_MS = 24 * HOUR_MS;

// `code` names the message the user sees.
export class SyncError extends Error {
  constructor(code, retryAt = 0) {
    super(code);
    this.code = code;
    this.retryAt = retryAt;
  }
}

export const fileName = (computerId) => `computer-${computerId}.txt`;

async function request(token, address, { method = "GET", body, etag } = {}) {
  const headers = { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` };
  if (etag) headers["If-None-Match"] = etag;
  if (body) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(API + address, {
      method, headers, cache: "no-store", credentials: "omit",
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new SyncError("offline");
  }
  if (response.ok || response.status === 304) return response;
  // GitHub locks a user out for a while after many tries with a bad token, and
  // then refuses a good one as well.
  if (response.status === 401) throw new SyncError("token", Date.now() + HOUR_MS);
  if (response.status === 403 || response.status === 429) {
    const wait = Number(response.headers.get("Retry-After"));
    if (wait) throw new SyncError("limit", Date.now() + wait * 1000);
    if (response.headers.get("X-RateLimit-Remaining") === "0") {
      throw new SyncError("limit", Number(response.headers.get("X-RateLimit-Reset")) * 1000);
    }
    if (response.status === 429) throw new SyncError("limit", Date.now() + 60_000);
    const { message = "" } = await response.json().catch(() => ({}));
    if (/not accessible/i.test(message)) throw new SyncError("token", Date.now() + HOUR_MS);
    throw new SyncError("limit", Date.now() + (/rate limit/i.test(message) ? 1 : 10) * 60_000);
  }
  if (response.status === 404) throw new SyncError("missing");
  throw new SyncError("server");
}

async function json(response) {
  try {
    return await response.json();
  } catch {
    throw new SyncError("offline");
  }
}

const path = (id) => `/gists/${encodeURIComponent(id)}`;

// Every gist of ours, the one in use first. Normally there is only one.
async function list(token) {
  const found = [];
  for (let page = 1; ; page++) {
    const gists = await json(await request(token, `/gists?per_page=100&page=${page}`));
    found.push(...gists.filter((gist) => gist.files?.[INDEX]));
    if (gists.length < 100) break;
  }
  // Computers that create one at the same moment must settle on the same.
  return found.sort((a, b) =>
    a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

// Finds the gist the other computers use. Returns { id, index, salt, proof };
// `index` stays the same for as long as the passphrase does.
export async function find(token) {
  const [first] = await list(token);
  if (!first) return null;
  const gist = await json(await request(token, path(first.id)));
  const index = gist.files?.[INDEX]?.content;
  try {
    const { salt, proof } = JSON.parse(index);
    if (typeof salt !== "string" || typeof proof !== "string") throw new Error();
    return { id: gist.id, index, salt, proof };
  } catch {
    throw new SyncError("unreadable");
  }
}

export const create = (token, salt, proof) =>
  post(token, { [INDEX]: { content: JSON.stringify({ salt, proof }) } }).then(({ id }) => id);

async function post(token, files) {
  let response;
  try {
    response = await request(token, "/gists", {
      method: "POST",
      body: {
        description: "Worktabs: encrypted tabs. Managed by the extension.",
        public: false,
        files,
      },
    });
  } catch (error) {
    // GitHub hides what a token may not do behind "not found".
    throw error.code === "missing" ? new SyncError("token") : error;
  }
  return json(response);
}

// Returns null when nothing changed, or { etag, files } with a file's text by
// computer id. The text is null when it could not be fetched whole.
export async function read(token, gistId, etag) {
  const response = await request(token, path(gistId), { etag });
  if (response.status === 304) return null;
  const gist = await json(response);
  const files = {};
  for (const [name, file] of Object.entries(gist.files || {})) {
    const id = name.match(/^computer-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.txt$/)?.[1];
    if (id) files[id] = file.truncated ? null : file.content;
  }
  const age = Date.parse(gist.updated_at) - Date.parse(gist.created_at);
  return { etag: response.headers.get("ETag"), files, old: age > RENEW_AFTER_MS };
}

// Pass null as the text to delete the file.
export async function write(token, gistId, computerId, text) {
  await request(token, path(gistId), {
    method: "PATCH",
    body: { files: { [fileName(computerId)]: text === null ? null : { content: text } } },
  });
}

export async function remove(token, gistId) {
  await request(token, path(gistId), { method: "DELETE" });
}

// Moves everything to a new gist and deletes the old one with its past
// versions. Returns the id of the new one, or null if the one to use now has to
// be looked up. At every step, whoever looks finds a complete gist.
export async function renew(token, gistId) {
  const old = await json(await request(token, path(gistId)));
  const files = {};
  for (const [name, { content, truncated }] of Object.entries(old.files)) {
    if (truncated) return gistId;
    files[name] = { content };
  }
  const fresh = await post(token, files);
  // Left behind by a move that was cut short. A recent one may be under way.
  const limit = Date.parse(fresh.created_at) - 60 * 60 * 1000;
  for (const { id, created_at } of await list(token)) {
    if (id === gistId || id === fresh.id || Date.parse(created_at) > limit) continue;
    const { files: found } = await json(await request(token, path(id)));
    if (found[INDEX].content === files[INDEX].content) await remove(token, id);
  }
  try {
    await remove(token, gistId);
  } catch (error) {
    // "Missing" means another computer moved first, and its gist is the one to
    // keep. After any other failure nobody knows whether the old one is gone.
    if (error.code === "missing") await remove(token, fresh.id);
    return null;
  }
  return fresh.id;
}
