import { WORDS } from "./words.js";

export const TURN_MS = 30_000;
export const LEAD_MS = 3_000; // 3-2-1, which also gives every phone time to catch up
export const GRACE_MS = 1_500; // a tick tapped on the buzzer still counts
export const CARD_SIZE = 5;
export const TARGETS = [15, 30, 45];
const MAX_PLAYERS = 30;
const TEAM_NAMES = ["Red", "Blue", "Green", "Purple"];

export class GameError extends Error {}
const fail = (message) => {
  throw new GameError(message);
};

const newTeams = (n) =>
  TEAM_NAMES.slice(0, n).map((name) => ({ name, score: 0, next: 0 }));

export function createRoom(code) {
  return {
    code,
    v: 1,
    phase: "lobby", // lobby | ready | playing | review | over
    target: 30,
    teams: newTeams(2),
    players: [], // { id, key, name, team }; key is that phone's secret
    removed: [],
    used: [],
    turn: null,
    turnNo: 0,
    last: null,
    winner: null,
  };
}

const members = (room, team) => room.players.filter((p) => p.team === team);

function smallestTeam(room) {
  const sizes = room.teams.map((_, i) => members(room, i).length);
  return sizes.indexOf(Math.min(...sizes));
}

export function drawCard(used, random = Math.random) {
  const pick = (exclude) => {
    const free = WORDS.map((_, i) => i).filter((i) => !exclude.has(i));
    const card = [];
    const cats = new Set();
    while (card.length < CARD_SIZE) {
      const pool = free.filter((i) => !cats.has(WORDS[i].cat));
      if (!pool.length) return null;
      const i = pool[Math.floor(random() * pool.length)];
      card.push(i);
      cats.add(WORDS[i].cat);
    }
    return card;
  };
  const card = pick(new Set(used));
  if (card) return { card, used: [...used, ...card] };
  const fresh = pick(new Set()); // pack finished: reshuffle
  return { card: fresh, used: fresh };
}

// Lines up the next team with players, and that team's next describer.
function nextTurn(room, fromTeam) {
  const n = room.teams.length;
  for (let step = 1; step <= n; step++) {
    const team = (fromTeam + step + n) % n;
    const group = members(room, team);
    if (!group.length) continue;
    const player = group[room.teams[team].next % group.length];
    room.teams[team].next++;
    room.turnNo++;
    room.turn = {
      n: room.turnNo,
      team,
      player: player.id,
      dice: null,
      card: null,
      got: [],
      startsAt: null,
      endsAt: null,
    };
    room.phase = "ready";
    return;
  }
  room.phase = "lobby";
  room.turn = null;
}

// The clock ends a turn by itself; nobody has to press anything.
export function settle(room, now) {
  if (room.phase === "playing" && now >= room.turn.endsAt)
    return { ...room, phase: "review" };
  return room;
}

export function act(original, key, action, now, random = Math.random) {
  const room = settle(structuredClone(original), now);
  const me = room.players.find((p) => p.key === key);
  const { type } = action;

  if (type === "join") {
    const name = String(action.name ?? "").trim().replace(/\s+/g, " ").slice(0, 16);
    if (!name) fail("Enter your name first.");
    if (me) me.name = name;
    else {
      if (action.auto && room.removed.includes(key)) fail("You were removed from this game.");
      if (room.players.length >= MAX_PLAYERS) fail("This game is full.");
      room.removed = room.removed.filter((k) => k !== key);
      let id;
      do id = Math.floor(random() * 1e9).toString(36);
      while (room.players.some((p) => p.id === id));
      room.players.push({ id, key, name, team: smallestTeam(room) });
    }
    room.v++;
    return room;
  }

  if (!me) fail("Join the game first.");
  const turn = room.turn;
  // Turn actions name the turn they were tapped in, so a double tap or a slow
  // phone can't affect the turn after it.
  const sameTurn = () => {
    if (!turn || action.turn !== turn.n) fail("That turn is already over.");
  };
  const isDescriber = turn?.player === me.id;

  switch (type) {
    case "team": {
      const team = Number(action.team);
      if (!room.teams[team]) fail("No such team.");
      if (isDescriber && room.phase !== "lobby" && room.phase !== "over")
        fail("Finish your turn before you switch team.");
      me.team = team;
      break;
    }
    case "teams": {
      if (room.phase !== "lobby") fail("The game has already started.");
      const n = Number(action.count);
      if (![2, 3, 4].includes(n)) fail("Pick 2, 3 or 4 teams.");
      room.teams = newTeams(n);
      room.players.forEach((p, i) => (p.team = i % n));
      break;
    }
    case "target":
      if (room.phase !== "lobby") fail("The game has already started.");
      if (!TARGETS.includes(action.target)) fail("Pick one of the targets.");
      room.target = action.target;
      break;
    case "start":
      if (room.phase !== "lobby") fail("The game has already started.");
      if (room.teams.some((_, i) => members(room, i).length < 2))
        fail("Every team needs at least 2 players.");
      nextTurn(room, Math.floor(random() * room.teams.length));
      break;
    case "go": {
      sameTurn();
      if (room.phase !== "ready") fail("This turn has already started.");
      if (!isDescriber) fail("Only the describer can start the clock.");
      const drawn = drawCard(room.used, random);
      room.used = drawn.used;
      turn.card = drawn.card;
      turn.got = drawn.card.map(() => false);
      turn.dice = Math.floor(random() * 3);
      turn.startsAt = now + LEAD_MS;
      turn.endsAt = turn.startsAt + TURN_MS;
      room.phase = "playing";
      break;
    }
    case "mark": {
      sameTurn();
      const late = room.phase === "review" && now > turn.endsAt + GRACE_MS;
      if (room.phase !== "playing" && room.phase !== "review") fail("The clock isn't running.");
      if (!isDescriber && !late) fail("Only the describer can tick words.");
      if (now < turn.startsAt) fail("Wait for the clock.");
      if (!Array.isArray(action.got) || action.got.length !== CARD_SIZE) fail("Bad ticks.");
      turn.got = action.got.map(Boolean);
      // All five: no point waiting for the clock.
      if (room.phase === "playing" && turn.got.every(Boolean)) {
        turn.endsAt = now;
        room.phase = "review";
      }
      break;
    }
    case "confirm": {
      sameTurn();
      if (room.phase !== "review") fail("The clock is still running.");
      const correct = turn.got.filter(Boolean).length;
      const points = Math.max(0, correct - turn.dice);
      const team = room.teams[turn.team];
      team.score += points;
      room.last = { team: turn.team, points };
      if (team.score >= room.target) {
        room.phase = "over";
        room.winner = turn.team;
      } else nextTurn(room, turn.team);
      break;
    }
    case "skip":
      sameTurn();
      if (room.phase !== "ready") fail("This turn has already started.");
      // Same team, next person.
      nextTurn(room, turn.team - 1);
      break;
    case "remove": {
      const gone = room.players.find((p) => p.id === action.id);
      if (!gone) return room;
      const active = turn?.player === gone.id;
      if (active && (room.phase === "playing" || room.phase === "review"))
        fail("Wait until their turn is over.");
      room.players = room.players.filter((p) => p !== gone);
      room.removed.push(gone.key);
      if (active && room.phase === "ready") nextTurn(room, turn.team - 1);
      break;
    }
    case "again":
      if (room.phase !== "over") fail("This game isn't finished.");
      room.teams.forEach((t) => (t.score = 0));
      room.phase = "lobby";
      room.turn = room.last = room.winner = null;
      break;
    default:
      fail("Unknown action.");
  }
  room.v++;
  return room;
}

// What one phone may see. The words stay hidden from everyone but the
// describer until they're ticked off or time is up.
export function view(stored, key, now) {
  const room = settle(stored, now);
  const me = room.players.find((p) => p.key === key);
  const { turn } = room;
  const open = room.phase === "review" || (turn && me?.id === turn.player);
  return {
    now,
    code: room.code,
    v: room.v,
    phase: room.phase,
    target: room.target,
    teams: room.teams.map(({ name, score }) => ({ name, score })),
    players: room.players.map(({ id, name, team }) => ({ id, name, team })),
    me: me?.id ?? null,
    removed: room.removed.includes(key),
    last: room.last,
    winner: room.winner,
    turn: turn && {
      ...turn,
      card: turn.card?.map((w, i) => (open || turn.got[i] ? WORDS[w].text : null)) ?? null,
    },
  };
}
