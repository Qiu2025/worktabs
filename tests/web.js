// The web pages being browsed, the one address of GitHub that is asked for, and
// an imitation of Google Drive.
import { createServer } from "node:http";

export async function startServer() {
  const drive = startDrive();
  const self = { drive, visits: [], redirects: {}, askedForVersion: [], loading: 0, most: 0 };
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    if (pathname.startsWith("/page/")) {
      const name = pathname.slice("/page/".length);
      self.visits.push(name);
      if (self.redirects[name]) {
        await new Promise((done) => setTimeout(done, 100));
        return response.writeHead(302, { Location: `/page/${self.redirects[name]}` }).end();
      }
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      });
      if (name.startsWith("slow")) {
        self.most = Math.max(self.most, ++self.loading);
        await new Promise((done) => setTimeout(done, 300));
        self.loading--;
      }
      // Like a page with an endless stream in it.
      if (name.startsWith("endless")) return response.write(`<title>Page ${name}</title>`);
      return response.end(`<title>Page ${name}</title><h1>${name}</h1>`);
    }
    if (/^\/(upload\/)?drive\//.test(pathname)) return drive.answer(request, response, self.origin);
    if (!pathname.startsWith("/repos/")) return response.writeHead(404).end();
    if (request.method === "GET") self.askedForVersion.push(request.headers.authorization);
    response.writeHead(200, { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" });
    response.end(JSON.stringify({ tag_name: "v99.0.0" }));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  self.origin = `http://127.0.0.1:${server.address().port}`;
  self.stop = () => {
    server.closeAllConnections();
    server.close();
  };
  return self;
}

// Keeps files, takes them in pieces and hands them out, as the real one does.
function startDrive() {
  const drive = { files: new Map(), uploads: new Map(), token: "token-1", failures: [], cut: 0 };
  let ids = 0;
  const read = async (request) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    return Buffer.concat(parts);
  };
  drive.answer = async (request, response, origin) => {
    const { pathname, searchParams } = new URL(request.url, origin);
    const answer = (status, body, headers = {}) => response.writeHead(status, {
      "Access-Control-Allow-Origin": request.headers.origin || "*",
      "Access-Control-Allow-Headers": request.headers["access-control-request-headers"] || "",
      "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE",
      "Access-Control-Expose-Headers": "Location,Range,Date", ...headers,
    }).end(body instanceof Buffer || body === undefined ? body : JSON.stringify(body));
    if (request.method === "OPTIONS") return answer(200);
    const body = await read(request);
    if (drive.failures.length) {
      const [status, reason] = drive.failures.shift();
      if (!status) return request.socket.destroy();
      return answer(status, { error: { errors: [{ reason }] } });
    }
    const session = searchParams.get("session");
    if (session) {
      const upload = drive.uploads.get(session);
      const [, from, total] = /^bytes (\*|\d+)(?:-\d+)?\/(\d+)$/.exec(request.headers["content-range"]);
      if (from !== "*") {
        // What it has already is ignored; the browser may send a piece again.
        if (Number(from) > upload.length) return answer(400, {});
        const taken = Buffer.concat([upload, body.subarray(upload.length - from)]);
        if (taken.length < total && taken.length % (256 * 1024)) return answer(400, {});
        if (drive.cut-- > 0) {
          // Only a part of it arrives before the connection breaks.
          drive.uploads.set(session, taken.subarray(0, upload.length + 256 * 1024));
          return request.socket.destroy();
        }
        drive.uploads.set(session, taken);
      }
      const now = drive.uploads.get(session);
      if (now.length < Number(total)) {
        return answer(308, undefined, now.length ? { Range: `bytes=0-${now.length - 1}` } : {});
      }
      drive.files.set(session, { bytes: now, createdTime: new Date().toISOString() });
      return answer(200, { id: session });
    }
    if (request.headers.authorization !== `Bearer ${drive.token}`) return answer(401, { error: {} });
    if (pathname.startsWith("/upload/")) {
      const id = `file-${++ids}`;
      if (JSON.parse(body).parents[0] !== "appDataFolder") return answer(403, { error: {} });
      drive.uploads.set(id, Buffer.alloc(0));
      return answer(200, undefined, { Location: `${origin}/upload/drive/v3/files?session=${id}` });
    }
    const id = pathname.split("/files/")[1];
    if (!id) {
      return answer(200, { files: [...drive.files].map(([one, { createdTime }]) => ({ id: one, createdTime })) });
    }
    if (!drive.files.has(id)) return answer(404, { error: {} });
    if (request.method === "DELETE") return drive.files.delete(id) && answer(204);
    return answer(200, drive.files.get(id).bytes);
  };
  return drive;
}
