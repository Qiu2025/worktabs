// The web pages being browsed, and the one address of GitHub that is asked for.
import { createServer } from "node:http";

export async function startServer() {
  const self = { visits: [], redirects: {}, askedForVersion: [], loading: 0, most: 0 };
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
