import { getCache } from "@vercel/functions";
import QRCode from "qrcode";
import { GameError, act, createRoom, view } from "../lib/game.js";

const TTL = 60 * 60 * 24;
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const cache = () => getCache({ namespace: "thirty-seconds" });

// The cache is shared between server instances. This copy covers the rare case
// of the cache dropping a room, and lets polls that arrive together share a read.
const local = new Map(); // code -> { room, at }
const POLL_REUSE_MS = 400;

function remember(code, room) {
  local.delete(code);
  local.set(code, { room, at: Date.now() });
  if (local.size > 200) local.delete(local.keys().next().value);
}

async function load(code, maxAge = 0) {
  const kept = local.get(code);
  if (kept && Date.now() - kept.at < maxAge) return kept.room;
  const shared = await cache().get(code);
  const mine = local.get(code)?.room;
  const room = !shared || (mine && mine.v > shared.v) ? mine : shared;
  if (room) remember(code, room);
  return room ?? null;
}

async function save(room) {
  remember(room.code, room);
  await cache().set(room.code, room, { ttl: TTL });
}

// One change at a time per room, so two taps can't overwrite each other.
const queues = new Map();
function exclusive(code, task) {
  const run = (queues.get(code) ?? Promise.resolve()).then(task, task);
  queues.set(code, run);
  const clear = () => queues.get(code) === run && queues.delete(code);
  run.then(clear, clear);
  return run;
}

const json = (body, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const cleanCode = (value) => String(value ?? "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);
const NOT_FOUND = { error: "No game with that code.", missing: true };

async function handle(request) {
  const url = new URL(request.url, "http://localhost");

  if (request.method === "GET") {
    const code = cleanCode(url.searchParams.get("code"));
    if (url.searchParams.has("qr")) {
      const svg = await QRCode.toString(`${url.origin}/?game=${code}`, { type: "svg", margin: 1 });
      return new Response(svg, {
        headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" },
      });
    }
    const room = await load(code, POLL_REUSE_MS);
    if (!room) return json(NOT_FOUND, 404);
    return json(view(room, request.headers.get("x-player") ?? "", Date.now()));
  }

  if (request.method !== "POST") return json({ error: "Not allowed." }, 405);
  const key = request.headers.get("x-player") ?? "";
  if (!/^[\w-]{16,64}$/.test(key)) return json({ error: "Reload the page and try again." }, 400);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "Bad request." }, 400);

  if (body.type === "create") {
    let code;
    do code = Array.from({ length: 4 }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join("");
    while (await load(code));
    const room = act(createRoom(code), key, { type: "join", name: body.name }, Date.now());
    await save(room);
    return json(view(room, key, Date.now()));
  }

  const code = cleanCode(body.code);
  return exclusive(code, async () => {
    const before = await load(code);
    if (!before) return json(NOT_FOUND, 404);
    const room = act(before, key, body, Date.now());
    await save(room);
    return json(view(room, key, Date.now()));
  });
}

export default {
  async fetch(request) {
    try {
      return await handle(request);
    } catch (error) {
      if (error instanceof GameError) return json({ error: error.message }, 409);
      console.error(error);
      return json({ error: "Something went wrong. Try again." }, 500);
    }
  },
};
