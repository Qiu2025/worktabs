// A small imitation of GitHub's gist API, and of the web pages being browsed.
import { createHash } from "node:crypto";
import { createServer } from "node:http";

export const TOKEN = "test-token";

export async function startServer() {
  const gists = new Map();
  const self = { gists, down: false, delay: 0, writes: 0, created: 0, visits: [], redirects: {}, askedForVersion: [],
    token: TOKEN, refused: 0 };
  const etag = (gist) => `W/"${createHash("sha256").update(JSON.stringify(gist)).digest("hex")}"`;

  const api = (request, path, body) => {
    if (self.down) return [502, {}];
    if (path.startsWith("/repos/")) {
      self.askedForVersion.push(request.headers.authorization);
      return [200, { tag_name: "v99.0.0" }];
    }
    if (request.headers.authorization !== `Bearer ${self.token}`) {
      self.refused++;
      return [401, {}];
    }
    if (request.method === "GET" && path === "/gists") {
      return [200, [...gists.values()].map((gist) => ({
        ...gist, files: Object.fromEntries(Object.keys(gist.files).map((name) => [name, {}])),
      }))];
    }
    if (request.method === "POST" && path === "/gists") {
      const id = `gist${++self.created}`;
      const created_at = new Date().toISOString();
      gists.set(id, { id, created_at, updated_at: created_at, public: body.public, files: body.files });
      return [201, gists.get(id)];
    }
    const gist = gists.get(path.slice("/gists/".length));
    if (!gist) return [404, {}];
    if (request.method === "DELETE") {
      gists.delete(gist.id);
      return [204];
    }
    if (request.method === "PATCH") {
      self.writes++;
      gist.updated_at = new Date().toISOString();
      for (const [name, file] of Object.entries(body.files)) {
        if (file) gist.files[name] = file;
        else delete gist.files[name];
      }
    } else if (request.headers["if-none-match"] === etag(gist)) {
      return [304];
    }
    return [200, gist, { ETag: etag(gist) }];
  };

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
      // Like a page with an endless stream in it.
      if (name.startsWith("endless")) return response.write(`<title>Page ${name}</title>`);
      return response.end(`<title>Page ${name}</title><h1>${name}</h1>`);
    }
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, If-None-Match",
      "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE",
      "Access-Control-Expose-Headers": "ETag",
    };
    if (request.method === "OPTIONS") return response.writeHead(204, cors).end();
    let text = "";
    for await (const chunk of request) text += chunk;
    if (self.delay) await new Promise((done) => setTimeout(done, self.delay));
    const [status, data, headers] = api(request, pathname, text && JSON.parse(text));
    response.writeHead(status, { ...cors, ...headers, "Content-Type": "application/json" });
    response.end(data && JSON.stringify(data));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  self.origin = `http://127.0.0.1:${server.address().port}`;
  self.stop = () => {
    server.closeAllConnections();
    server.close();
  };
  return self;
}
