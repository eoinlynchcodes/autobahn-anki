const $ = (id) => document.getElementById(id);
const app = $("app");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const key = store.get("key") ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
store.set("key", key);

let code = (new URLSearchParams(location.search).get("game") ?? "").toUpperCase().slice(0, 4);
let game = null; // latest state from the server
let offset = 0; // server clock minus this phone's clock
let bestTrip = Infinity;
let ticks = null; // ticks tapped here that the server hasn't confirmed yet
let busy = false;
let offline = false;

// ---------- server ----------
async function call(body) {
  const sent = Date.now();
  const res = await fetch(body ? "/api/room" : `/api/room?code=${code}`, {
    method: body ? "POST" : "GET",
    headers: { "x-player": key, ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify({ code, ...body }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { missing: data.missing, known: true });
  // The quickest round trip gives the best estimate of the server's clock.
  const trip = Date.now() - sent;
  if (trip <= bestTrip) {
    bestTrip = trip;
    offset = data.now - (sent + trip / 2);
  }
  return data;
}
const serverNow = () => Date.now() + offset;

function accept(next) {
  if (game && game.code === next.code && next.v < game.v) return; // arrived late
  game = next;
  render();
}

async function send(body) {
  if (busy) return;
  busy = true;
  unlockSound();
  try {
    accept(await call(body));
    return true;
  } catch (e) {
    toast(e.known ? e.message : "No connection. Try again.");
  } finally {
    busy = false;
  }
}

// Ticks show at once and go out one request at a time, newest state last.
let sendingTicks = false;
async function sendTicks() {
  if (sendingTicks) return;
  sendingTicks = true;
  let tries = 0;
  while (ticks) {
    const { turn, got } = ticks;
    try {
      const next = await call({ type: "mark", turn, got });
      if (ticks?.got === got) ticks = null;
      accept(next);
      tries = 0;
    } catch (e) {
      if (e.known || ++tries > 5) {
        ticks = null;
        toast(e.known ? e.message : "No connection. Check the ticks.");
        render();
      } else await new Promise((r) => setTimeout(r, 400));
    }
  }
  sendingTicks = false;
}

async function poll() {
  if (code && game && !document.hidden) {
    try {
      const next = await call();
      if (offline) toast("");
      offline = false;
      if (next.me) accept(next);
      else if (next.removed) leave("You were removed from this game.");
      else accept(await call({ type: "join", name: store.get("name"), auto: true }));
    } catch (e) {
      if (e.missing) leave("That game has ended.");
      else if (!e.known && !offline) {
        offline = true;
        toast("Reconnecting…", true);
      }
    }
  }
  setTimeout(poll, 1200);
}

function leave(message) {
  game = null;
  code = "";
  history.replaceState(null, "", "/");
  render();
  if (message) toast(message);
}

// ---------- phone features ----------
let toastTimer;
function toast(message, stay) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").classList.toggle("show", !!message);
  if (message && !stay) toastTimer = setTimeout(() => toast(""), 3500);
}

let audio;
function unlockSound() {
  try {
    audio ??= new (window.AudioContext ?? window.webkitAudioContext)();
    if (audio.state !== "running") audio.resume();
  } catch { /* no sound on this phone */ }
}
function beep(freq, length = 0.12, volume = 0.25) {
  if (audio?.state !== "running") return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = "square";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(volume, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + length);
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + length);
}

let wakeLock;
async function stayAwake() {
  if (!game || document.hidden || (wakeLock && !wakeLock.released)) return;
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* not supported */ }
}
document.addEventListener("visibilitychange", stayAwake);

// ---------- screens ----------
const person = (id) => game.players.find((p) => p.id === id);
const teamName = (i) => `${esc(game.teams[i].name)} team`;

const scores = () => `<div class="scores">${game.teams
  .map((t, i) => `<div class="t${i} ${game.turn?.team === i ? "on" : ""}"><span>${esc(t.name)}</span><b>${t.score}</b></div>`)
  .join("")}</div>`;

const rosters = () => `<div class="teams">${game.teams
  .map((t, i) => {
    const mine = person(game.me)?.team === i;
    return `<section class="team t${i}"><header>${esc(t.name)}</header><ul>${game.players
      .filter((p) => p.team === i)
      .map((p) => `<li><span>${esc(p.name)}${p.id === game.me ? " (you)" : ""}</span>${
        p.id === game.me ? "" : `<button data-do="remove" data-id="${p.id}" aria-label="Remove ${esc(p.name)}">✕</button>`}</li>`)
      .join("")}</ul>${mine ? "" : `<button data-do="team" data-team="${i}">Join ${esc(t.name)}</button>`}</section>`;
  })
  .join("")}</div>`;

const invite = () => `<section class="invite">
  <div><h2>Game code</h2><div class="code">${esc(game.code)}</div><p>Scan this, or send the link.</p></div>
  <img src="/api/room?qr&code=${esc(game.code)}" alt="QR code to join this game" />
  <button class="big" data-do="share">Send the link</button>
</section>`;

const choice = (label, action, options, current) => `<div class="choice"><span>${label}</span><div>${options
  .map((o) => `<button data-do="${action}" data-value="${o}" aria-pressed="${o === current}">${o}</button>`)
  .join("")}</div></div>`;

function home() {
  const name = esc(store.get("name") ?? "");
  return `<div class="hero"><div class="logo">30</div><h1>Five words. Thirty seconds.</h1>
    <p class="soft">Get your team to say every word on your card, without saying it yourself.</p></div>
    <form class="stack" id="enter">
      <label>Your name<input name="name" maxlength="16" autocomplete="given-name" value="${name}" /></label>
      ${code
        ? `<button class="big" value="join">Join game ${esc(code)}</button>
           <button class="link" type="button" data-do="forget">Use a different game</button>`
        : `<button class="big" value="create">Start a new game</button>
           <label>Or join one<input class="code-in" name="code" maxlength="4" autocomplete="off" autocapitalize="characters" placeholder="4-letter code" /></label>
           <button class="big alt" value="join">Join game</button>`}
    </form>`;
}

function lobby() {
  const short = game.teams.some((_, i) => game.players.filter((p) => p.team === i).length < 2);
  return `${invite()}${rosters()}
    ${choice("Teams", "teams", [2, 3, 4], game.teams.length)}
    ${choice("Points to win", "target", [15, 30, 45], game.target)}
    <div class="stack push">
      ${short ? `<p class="soft center">Every team needs at least 2 players.</p>` : ""}
      <button class="big" data-do="start" ${short ? "disabled" : ""}>Everyone's in, start</button>
    </div>`;
}

function ready() {
  const { turn, last } = game;
  const mine = turn.player === game.me;
  const who = esc(person(turn.player)?.name ?? "Someone");
  const myTeam = person(game.me)?.team === turn.team;
  return `${scores()}
    <div class="hero">
      ${last ? `<p class="soft">${teamName(last.team)} got ${last.points} ${last.points === 1 ? "point" : "points"}</p>` : ""}
      <span class="badge t${turn.team}">${teamName(turn.team)}</span>
      <h1>${mine ? "Your turn to describe" : `${who} is describing`}</h1>
      <p class="soft">${mine
        ? "You'll get 5 words. Don't say any part of them, spell them or use rhymes. Tap each one your team gets."
        : myTeam ? "You're guessing. Shout out answers!" : "Listen out for cheating."}</p>
    </div>
    ${mine ? `<button class="big" data-do="go">Start my 30 seconds</button>` : ""}
    <button class="link" data-do="skip">${mine ? "Pass to a teammate" : `${who} not here? Skip them`}</button>
    <details><summary>Players and game code (${esc(game.code)})</summary><div class="stack" style="padding-top:12px">${rosters()}${invite()}</div></details>`;
}

const cardRows = (tappable) => {
  const { turn } = game;
  const got = ticks?.turn === turn.n ? ticks.got : turn.got;
  return `<div class="card">${turn.card
    .map((w, i) => tappable
      ? `<button data-do="tick" data-i="${i}" aria-pressed="${got[i]}" class="${got[i] ? "got" : ""}"><span class="tick">✓</span>${esc(w)}</button>`
      : `<p class="${got[i] ? "got" : ""}"><span class="tick">✓</span>${w ? esc(w) : ""}</p>`)
    .join("")}</div>`;
};

function playing() {
  const { turn } = game;
  const mine = turn.player === game.me;
  const who = esc(person(turn.player)?.name ?? "Someone");
  if (serverNow() < turn.startsAt)
    return `<div class="hero"><h1>${mine ? "Get ready to describe" : `${who} is about to start`}</h1><div class="clock huge" id="clock"></div></div>`;
  if (mine) return `<div class="clock" id="clock"></div>${cardRows(true)}<p class="center push">Tap a word when your team says it.</p>`;
  const found = turn.got.filter(Boolean).length;
  return `<div class="hero"><span class="badge t${turn.team}">${teamName(turn.team)}</span>
    <h1>${who} is describing</h1><div class="clock huge" id="clock"></div><p class="sum"><b>${found}</b> of 5 guessed</p></div>`;
}

function review() {
  const { turn } = game;
  const got = ticks?.turn === turn.n ? ticks.got : turn.got;
  const n = got.filter(Boolean).length;
  const points = Math.max(0, n - turn.dice);
  const mine = turn.player === game.me;
  return `${scores()}
    <h1 class="center">${n === 5 ? "All five!" : "Time's up!"}</h1>
    ${cardRows(turn.card.every((w) => w !== null))}
    <p class="sum">${n} guessed, minus ${turn.dice} on the dice<br /><b>${points} ${points === 1 ? "point" : "points"}</b> for ${teamName(turn.team)}</p>
    <div class="stack push"><p class="soft center">Tap a word to correct it.</p>
    <button class="big ${mine ? "" : "alt"}" data-do="confirm">Save score, next turn</button></div>`;
}

function over() {
  return `<div class="hero"><span class="badge t${game.winner}">${teamName(game.winner)}</span>
    <h1>${teamName(game.winner)} wins!</h1>
    <p>${game.players.filter((p) => p.team === game.winner).map((p) => esc(p.name)).join(", ")}</p></div>
    ${scores()}<button class="big" data-do="again">Play again</button>`;
}

let shown = "";
let shownPhase = "";
function render() {
  // This phone's clock ends the turn on time, without waiting for the next poll.
  if (game?.phase === "playing" && serverNow() >= game.turn.endsAt) game = { ...game, phase: "review", early: true };
  let html;
  if (!game) html = home();
  else html = { lobby, ready, playing, review, over }[game.phase]();
  if (html !== shown) {
    const open = app.querySelector("details")?.open;
    app.innerHTML = shown = html;
    if (open && app.querySelector("details")) app.querySelector("details").open = true;
  }
  const phase = game ? `${game.phase}${game.turn?.n ?? ""}` : "home";
  if (phase !== shownPhase) {
    shownPhase = phase;
    scrollTo(0, 0);
  }
  stayAwake();
  paint();
}

// ---------- the clock ----------
let lastSecond = null;
let wasCounting = false;
function paint() {
  const running = game?.phase === "playing";
  if (!running) {
    $("drain").style.transform = "scaleY(0)";
    lastSecond = null;
    return;
  }
  const now = serverNow();
  const { startsAt, endsAt } = game.turn;
  const counting = now < startsAt;
  const left = counting ? startsAt - now : endsAt - now;
  const second = Math.max(0, Math.ceil(left / 1000));
  $("drain").style.transform = `scaleY(${counting ? 1 : Math.max(0, left / 30000)})`;
  const clock = $("clock");
  if (clock) {
    if (clock.textContent !== String(second)) clock.textContent = second;
    clock.classList.toggle("hurry", !counting && second <= 5);
  }
  if (second !== lastSecond) {
    if (lastSecond !== null && (counting || second <= 5) && second > 0) beep(counting ? 520 : 880);
    lastSecond = second;
  }
}
function frame() {
  if (game?.phase === "playing") {
    const now = serverNow();
    const counting = now < game.turn.startsAt;
    if (now >= game.turn.endsAt) {
      beep(180, 0.9, 0.4);
      navigator.vibrate?.([200, 80, 400]);
      render();
    } else if (wasCounting && !counting) {
      beep(1040, 0.3);
      render();
    } else paint();
    wasCounting = counting;
  }
  requestAnimationFrame(frame);
}

// ---------- taps ----------
app.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const name = form.get("name").trim();
  if (!name) return toast("Enter your name first.");
  store.set("name", name);
  // Enter in the code box should join, though "new game" is the first button.
  const typed = (form.get("code") ?? "").trim().toUpperCase();
  const creating = event.submitter?.value === "create" && !typed;
  if (!creating && !code && typed.length !== 4) return toast("Enter the 4-letter game code.");
  const before = code;
  if (!creating) code = code || typed;
  if (await send({ type: creating ? "create" : "join", name })) {
    code = game.code;
    history.replaceState(null, "", `/?game=${code}`);
  } else code = before;
});

app.addEventListener("click", async (event) => {
  const el = event.target.closest("[data-do]");
  if (!el) return;
  const turn = game?.turn?.n;
  const { value, id, team, i } = el.dataset;
  switch (el.dataset.do) {
    case "forget": return leave();
    case "share": {
      const url = `${location.origin}/?game=${game.code}`;
      if (navigator.share) return navigator.share({ title: "30 Seconds", text: `Join our game of 30 Seconds. Code: ${game.code}`, url }).catch(() => {});
      try {
        await navigator.clipboard.writeText(url);
        return toast("Link copied.");
      } catch {
        return toast(url);
      }
    }
    case "team": return send({ type: "team", team: Number(team) });
    case "teams": return send({ type: "teams", count: Number(value) });
    case "target": return send({ type: "target", target: Number(value) });
    case "remove": return confirm(`Remove ${person(id)?.name} from the game?`) && send({ type: "remove", id });
    case "skip": return confirm("Pass this turn to the next person on the team?") && send({ type: "skip", turn });
    case "confirm":
      if (ticks) return toast("Saving the ticks, try again.");
      return send({ type: "confirm", turn });
    case "tick": {
      unlockSound();
      const got = [...(ticks?.turn === turn ? ticks.got : game.turn.got)];
      got[i] = !got[i];
      if (got[i]) beep(1300, 0.08);
      ticks = { turn, got };
      render();
      return sendTicks();
    }
    default: return send({ type: el.dataset.do, turn });
  }
});
document.addEventListener("pointerdown", unlockSound);

// ---------- go ----------
render();
if (code && store.get("name")) {
  // Refreshed or came back: step straight into the game if already a player.
  call().then((state) => state.me && accept(state)).catch((e) => e.missing && leave("That game has ended."));
}
poll();
requestAnimationFrame(frame);
