import { describe, expect, it } from "vitest";
import { type Grade, type MemoryState, retrievability, review } from "./memory-model";
import {
  type Direction,
  type EngineSettings,
  type Pick,
  StudyEngine,
  type StudyCard,
  itemKey,
} from "./study-engine";

const BOTH: EngineSettings = { directions: "both", newCards: "auto" };
const DAY = 24 * 60 * 60 * 1000;
const t0 = new Date("2026-03-01T09:00:00Z");

function makeCards(count: number): StudyCard[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `c${i}`,
    front: `wort${i}`,
    back: `word${i}`,
    notes: null,
  }));
}

/** Memory for cards learned forward a while ago and due around `now`. */
function learnedForward(cards: StudyCard[], daysAgo: number) {
  return cards.map((card) => ({
    cardId: card.id,
    direction: "forward" as Direction,
    state: review(null, 3, new Date(t0.getTime() - daysAgo * DAY)),
  }));
}

function run(engine: StudyEngine, steps: number, grade: (pick: Pick, step: number) => Grade) {
  const picks: Pick[] = [];
  for (let i = 0; i < steps; i++) {
    const now = new Date(t0.getTime() + i * 10_000);
    const pick = engine.next(now);
    if (!pick) break;
    picks.push(pick);
    engine.answer(pick, grade(pick, i), { responseMs: 4000, typed: null }, now);
  }
  return picks;
}

describe("StudyEngine", () => {
  it("brings a missed card back after three other cards, then checks it again later", () => {
    const engine = new StudyEngine(makeCards(30), [], BOTH);
    const picks = run(engine, 40, (pick, step) => (step === 0 ? 1 : pick.reason === "new" ? 4 : 3));
    const missedKey = picks[0].item.key;
    const showings = picks.flatMap((pick, i) => (pick.item.key === missedKey ? [i] : []));
    // After 3 other cards, then after 8 more
    expect(showings.slice(0, 3)).toEqual([0, 4, 13]);
    expect(picks[4].reason).toBe("retest");
    expect(picks[13].reason).toBe("retest");
  });

  it("asks the other direction a few cards after a card is learned", () => {
    const engine = new StudyEngine(makeCards(30), [], BOTH);
    const picks = run(engine, 12, () => 3);
    const first = picks[0].item;
    expect(first.direction).toBe("forward");
    const reverseAt = picks.findIndex((p) => p.item.key === itemKey(first.card.id, "reverse"));
    expect(reverseAt).toBeGreaterThan(1);
    expect(reverseAt).toBeLessThanOrEqual(6);
    expect(picks[reverseAt].reason).toBe("new-direction");
  });

  it("never shows the same card twice in a row when there's a choice", () => {
    const engine = new StudyEngine(makeCards(5), [], BOTH);
    const picks = run(engine, 200, (_, step) => ((step * 7) % 5 === 0 ? 1 : 3));
    for (let i = 1; i < picks.length; i++) {
      expect(picks[i].item.card.id).not.toBe(picks[i - 1].item.card.id);
    }
  });

  it("keeps going when there's nothing due and nothing new", () => {
    const cards = makeCards(3);
    const memory = cards.flatMap((card) =>
      (["forward", "reverse"] as const).map((direction) => ({
        cardId: card.id,
        direction,
        state: review(null, 4, t0),
      }))
    );
    const engine = new StudyEngine(cards, memory, BOTH);
    const picks = run(engine, 50, () => 3);
    expect(picks).toHaveLength(50);
    expect(picks.every((p) => p.reason === "ahead" || p.reason === "retest")).toBe(true);
  });

  it("stops adding new cards while you're struggling, and resumes once you recover", () => {
    const cards = makeCards(60);
    // 30 due reviews you keep missing, and 30 new cards waiting
    const due = new StudyEngine(cards, learnedForward(cards.slice(0, 30), 20), BOTH);
    const struggling = run(due, 20, (pick) => (pick.reason === "new" ? 3 : 1));
    expect(due.challenge().level).toBe("consolidate");
    const introduces = (p: Pick) => p.reason === "new" || p.reason === "new-direction";
    expect(struggling.slice(10).filter(introduces)).toHaveLength(0);

    const recovering = run(due, 40, () => 3);
    expect(due.challenge().level).toBe("push");
    expect(recovering.filter(introduces).length).toBeGreaterThan(5);
  });

  it("introduces new cards faster when you're doing well", () => {
    const cards = makeCards(200);
    const memory = learnedForward(cards.slice(0, 100), 20);
    const acing = new StudyEngine(cards, memory, BOTH);
    const coasting = new StudyEngine(cards, memory.map((m) => ({ ...m, state: { ...m.state } })), BOTH);
    const acingNew = run(acing, 60, () => 3).filter((p) => p.reason === "new").length;
    const coastingNew = run(coasting, 60, (_, i) => (i % 4 === 0 ? 1 : 3)).filter((p) => p.reason === "new").length;
    expect(acingNew).toBeGreaterThan(coastingNew);
  });

  it("spaces out stubborn cards instead of alternating between them", () => {
    // A small deck, nothing due or new, and two cards you keep missing
    const cards = makeCards(8);
    const memory = cards.flatMap((card) =>
      (["forward", "reverse"] as const).map((direction) => ({
        cardId: card.id,
        direction,
        state: review(null, 3, t0),
      }))
    );
    const engine = new StudyEngine(cards, memory, BOTH);
    const stubborn = new Set(["c0", "c1"]);
    const picks = run(engine, 60, (pick) => (stubborn.has(pick.item.card.id) ? 1 : 3));
    const stubbornPicks = picks.filter((p) => stubborn.has(p.item.card.id)).length;
    expect(stubbornPicks).toBeLessThan(picks.length / 2);
  });

  it("only asks the chosen direction", () => {
    const engine = new StudyEngine(makeCards(20), [], { directions: "reverse", newCards: "auto" });
    const picks = run(engine, 40, (_, i) => (i % 3 === 0 ? 1 : 3));
    expect(picks.every((p) => p.item.direction === "reverse")).toBe(true);
  });

  it("gives the weaker direction more of the due reviews", () => {
    const cards = makeCards(40);
    const memory = cards.flatMap((card) =>
      (["forward", "reverse"] as const).map((direction) => ({
        cardId: card.id,
        direction,
        state: review(null, 3, new Date(t0.getTime() - 5 * DAY)),
      }))
    );
    const engine = new StudyEngine(cards, memory, { directions: "both", newCards: "off" }, {
      forward: { correct: 90, total: 100 },
      reverse: { correct: 55, total: 100 },
    });
    expect(engine.weakerDirection()).toBe("reverse");
    const picks = run(engine, 20, () => 3);
    const reverse = picks.filter((p) => p.item.direction === "reverse").length;
    expect(reverse).toBeGreaterThan(picks.length / 2);
  });

  it("asks a mixed-up card next to the one it was confused with", () => {
    const cards: StudyCard[] = [
      { id: "a", front: "bekommen", back: "to get", notes: null },
      { id: "b", front: "werden", back: "to become", notes: null },
      ...makeCards(10),
    ];
    const engine = new StudyEngine(cards, [], { directions: "reverse", newCards: "auto" });
    const now = t0;
    const pick = engine.next(now)!;
    expect(pick.item.card.id).toBe("a");
    // "to get" -> typed "werden", which is card b's answer
    engine.answer(pick, 1, { responseMs: 3000, typed: "werden" }, now);
    expect(engine.confusions).toHaveLength(1);

    const following = [];
    for (let i = 0; i < 4; i++) {
      const next = engine.next(now)!;
      following.push(next);
      engine.answer(next, 3, { responseMs: 3000, typed: null }, now);
    }
    const contrast = following.find((p) => p.reason === "contrast");
    expect(contrast?.item.card.id).toBe("b");
    expect(contrast?.contrastWith?.id).toBe("a");

    // Making the same mix-up again doesn't list it twice
    const again = engine.getItem("a", "reverse")!;
    engine.answer({ item: again, reason: "retest", recall: null, contrastWith: null }, 1, { responseMs: 3000, typed: "werden" }, now);
    expect(engine.confusions).toHaveLength(1);
  });

  it("lists cards that aren't sticking, with what you answered", () => {
    const engine = new StudyEngine(makeCards(20), [], BOTH);
    let target: string | null = null;
    for (let i = 0; i < 40; i++) {
      const pick = engine.next(t0)!;
      target ??= pick.item.key;
      const miss = pick.item.key === target;
      engine.answer(pick, miss ? 1 : 3, { responseMs: 3000, typed: miss ? `guess${i}` : null }, t0);
    }
    const [worst] = engine.weakSpots();
    expect(worst.item.key).toBe(target);
    expect(worst.misses).toBeGreaterThanOrEqual(2);
    expect(worst.wrongAnswers.length).toBe(worst.misses);
  });

  it("holds a simulated learner near the target accuracy while adding material", () => {
    // Hidden truth: each card is easier or harder than the engine assumes
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const cards = makeCards(300);
    const hardness = new Map(cards.map((card) => [card.id, 0.4 + random() * 1.4]));
    const truth = new Map<string, MemoryState>();
    const engine = new StudyEngine(cards, [], BOTH);

    let time = t0.getTime();
    for (let i = 0; i < 400; i++) {
      const now = new Date(time);
      const pick = engine.next(now)!;
      const state = truth.get(pick.item.key);
      const chance = state
        ? Math.pow(retrievability(state, now), hardness.get(pick.item.card.id)!)
        : pick.reason === "new" ? 0.25 : 0.6; // new-direction: you know it the other way
      const correct = random() < chance;
      const grade: Grade = correct ? (random() < 0.2 ? 4 : 3) : 1;
      truth.set(pick.item.key, review(state ?? null, grade, now));
      engine.answer(pick, grade, { responseMs: 4000, typed: null }, now);
      time += 8000;
    }

    const stats = engine.stats(new Date(time));
    expect(stats.accuracy).toBeGreaterThan(0.7);
    expect(stats.accuracy).toBeLessThan(0.97);
    expect(stats.introduced).toBeGreaterThan(30);
    // Most cards learned one way got asked the other way too
    const learned = cards.filter((c) => truth.has(itemKey(c.id, "forward")));
    const both = learned.filter((c) => truth.has(itemKey(c.id, "reverse")));
    expect(both.length / learned.length).toBeGreaterThan(0.7);
  });
});
