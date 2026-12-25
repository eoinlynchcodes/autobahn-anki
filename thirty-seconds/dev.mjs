// Local server: static files plus the API. Rooms live in memory.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import api from "./api/room.js";

const port = Number(process.env.PORT ?? 3030);
const FILES = { "/": ["index.html", "text/html"], "/app.js": ["app.js", "text/javascript"], "/style.css": ["style.css", "text/css"] };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/api/room") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const out = await api.fetch(
      new Request(url, {
        method: req.method,
        headers: req.headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      }),
    );
    res.writeHead(out.status, Object.fromEntries(out.headers));
    return res.end(Buffer.from(await out.arrayBuffer()));
  }
  const file = FILES[url.pathname];
  if (!file) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": `${file[1]}; charset=utf-8` });
  res.end(await readFile(new URL(`./public/${file[0]}`, import.meta.url)));
}).listen(port, () => console.log(`http://localhost:${port}`));
