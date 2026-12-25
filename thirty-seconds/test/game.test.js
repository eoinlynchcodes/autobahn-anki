import { describe, expect, it } from "vitest";
import { LEAD_MS, TURN_MS, act, createRoom, drawCard, view } from "../lib/game.js";
import { WORDS } from "../lib/words.js";

const T = 1_000_000;
function started() {
  let room = createRoom("ABCD");
  for (const n of ["a", "b", "c", "d"]) room = act(room, n, { type: "join", name: n }, T);
  return act(room, "a", { type: "start" }, T);
}
const describer = (room) => room.players.find((p) => p.id === room.turn.player);
const running = () => {
  const room = started();
  return act(room, describer(room).key, { type: "go", turn: room.turn.n }, T);
};
const END = T + LEAD_MS + TURN_MS;

describe("30 seconds", () => {
  it("has no duplicate words", () => {
    expect(new Set(WORDS.map((w) => w.text)).size).toBe(WORDS.length);
  });

  it("deals five categories, no repeats until the pack runs out", () => {
    let used = [];
    for (let i = 0; i < 60; i++) {
      const d = drawCard(used);
      expect(new Set(d.card.map((w) => WORDS[w].cat)).size).toBe(5);
      expect(d.card.some((w) => used.includes(w))).toBe(false);
      used = d.used;
    }
    expect(drawCard(WORDS.map((_, i) => i)).card).toHaveLength(5);
  });

  it("balances teams and needs two players on each", () => {
    let room = createRoom("ABCD");
    for (const n of ["a", "b", "c"]) room = act(room, n, { type: "join", name: n }, T);
    expect(room.players.map((p) => p.team)).toEqual([0, 1, 0]);
    expect(() => act(room, "a", { type: "start" }, T)).toThrow("at least 2");
  });

  it("runs for exactly 30 seconds after the countdown", () => {
    const room = running();
    expect(room.turn.endsAt - room.turn.startsAt).toBe(30_000);
    expect(view(room, "a", END - 1).phase).toBe("playing");
    expect(view(room, "a", END).phase).toBe("review");
  });

  it("shows words only to the describer until time is up, and never leaks keys", () => {
    const room = running();
    const d = describer(room).key;
    const other = room.players.find((p) => p.key !== d).key;
    expect(view(room, d, T).turn.card.every(Boolean)).toBe(true);
    expect(view(room, other, T).turn.card.some(Boolean)).toBe(false);
    expect(view(room, other, END).turn.card.every(Boolean)).toBe(true);
    expect(JSON.stringify(view(room, d, T).players)).not.toContain("key");
  });

  it("scores ticks minus dice, then passes to the other team", () => {
    let room = running();
    const { n, team } = room.turn;
    room.turn.dice = 1;
    room = act(room, describer(room).key, { type: "mark", turn: n, got: [1, 1, 1, 0, 0] }, END - 5);
    room = act(room, "a", { type: "confirm", turn: n }, END + 1);
    expect(room.teams[team].score).toBe(2);
    expect(room.turn.team).not.toBe(team);
    expect(() => act(room, "b", { type: "confirm", turn: n }, END + 2)).toThrow("already over");
  });

  it("ends early on all five and never scores below zero", () => {
    let room = running();
    room = act(room, describer(room).key, { type: "mark", turn: 1, got: [1, 1, 1, 1, 1] }, T + 9000);
    expect(room.phase).toBe("review");
    let zero = running();
    zero.turn.dice = 2;
    zero = act(zero, "a", { type: "confirm", turn: 1 }, END);
    expect(zero.last.points).toBe(0);
  });

  it("finishes at the target and can be replayed", () => {
    let room = running();
    room.teams[room.turn.team].score = 29;
    room.turn.dice = 0;
    room = act(room, describer(room).key, { type: "mark", turn: 1, got: [1, 0, 0, 0, 0] }, END - 5);
    room = act(room, "a", { type: "confirm", turn: 1 }, END);
    expect(room.phase).toBe("over");
    room = act(room, "b", { type: "again" }, END);
    expect(room.teams.map((t) => t.score)).toEqual([0, 0]);
    expect(room.phase).toBe("lobby");
  });

  it("skips and removes an absent describer within the team", () => {
    let room = started();
    const { team, player } = room.turn;
    const skipped = act(room, "a", { type: "skip", turn: 1 }, T);
    expect(skipped.turn.team).toBe(team);
    expect(skipped.turn.player).not.toBe(player);
    const by = room.players.find((p) => p.id !== player).key;
    room = act(room, by, { type: "remove", id: player }, T);
    expect(room.turn.team).toBe(team);
    expect(room.turn.player).not.toBe(player);
  });
});
