// Storage in a secret gist of the user's own GitHub account. Each computer
// writes only its own file, so two computers never overwrite each other.
const API = "https://api.github.com";
const INDEX = "worktabs.json";
const PREFIX = "computer-";

// `code` names the message the user sees.
export class SyncError extends Error {
  constructor(code, retryAt = 0) {
    super(code);
    this.code = code;
    this.retryAt = retryAt;
  }
}

export const fileName = (computerId) => `${PREFIX}${computerId}.txt`;

async function request(token, path, { method = "GET", body, etag } = {}) {
  const headers = { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` };
  if (etag) headers["If-None-Match"] = etag;
  if (body) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(API + path, {
      method, headers, cache: "no-store", credentials: "omit",
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new SyncError("offline");
  }
  if (response.ok || response.status === 304) return response;
  if (response.status === 401) throw new SyncError("token");
  if (response.status === 403 || response.status === 429) {
    const wait = Number(response.headers.get("Retry-After"));
    if (wait) throw new SyncError("limit", Date.now() + wait * 1000);
    if (response.headers.get("X-RateLimit-Remaining") === "0") {
      throw new SyncError("limit", Number(response.headers.get("X-RateLimit-Reset")) * 1000);
    }
    if (response.status === 429) throw new SyncError("limit", Date.now() + 60_000);
    const { message = "" } = await response.json().catch(() => ({}));
    if (/rate limit/i.test(message)) throw new SyncError("limit", Date.now() + 60_000);
    throw new SyncError("token");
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

// Finds the gist other computers already use. Returns { id, salt, proof }.
export async function find(token) {
  const found = [];
  for (let page = 1; ; page++) {
    const gists = await json(await request(token, `/gists?per_page=100&page=${page}`));
    found.push(...gists.filter((gist) => gist.files?.[INDEX]));
    if (gists.length < 100) break;
  }
  if (!found.length) return null;
  // Two computers set up at the same moment must settle on the same one.
  found.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const gist = await json(await request(token, `/gists/${encodeURIComponent(found[0].id)}`));
  try {
    const { salt, proof } = JSON.parse(gist.files[INDEX].content);
    if (typeof salt !== "string" || typeof proof !== "string") throw new Error();
    return { id: gist.id, salt, proof };
  } catch {
    throw new SyncError("unreadable");
  }
}

export async function create(token, salt, proof) {
  let response;
  try {
    response = await request(token, "/gists", {
      method: "POST",
      body: {
        description: "Worktabs: encrypted tabs. Managed by the extension.",
        public: false,
        files: { [INDEX]: { content: JSON.stringify({ salt, proof }) } },
      },
    });
  } catch (error) {
    // GitHub hides what a token may not do behind "not found".
    throw error.code === "missing" ? new SyncError("token") : error;
  }
  return (await json(response)).id;
}

// Returns null when nothing changed, or { etag, files } with a file's text by
// computer id. The text is null when it could not be fetched whole.
export async function read(token, gistId, etag) {
  const response = await request(token, `/gists/${encodeURIComponent(gistId)}`, { etag });
  if (response.status === 304) return null;
  const files = {};
  for (const [name, file] of Object.entries((await json(response)).files || {})) {
    const id = name.match(/^computer-([\w-]+)\.txt$/)?.[1];
    if (id) files[id] = file.truncated ? null : file.content;
  }
  return { etag: response.headers.get("ETag"), files };
}

// Pass null as the text to delete the file.
export async function write(token, gistId, computerId, text) {
  await request(token, `/gists/${encodeURIComponent(gistId)}`, {
    method: "PATCH",
    body: { files: { [fileName(computerId)]: text === null ? null : { content: text } } },
  });
}
