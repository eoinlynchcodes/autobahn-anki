// The adaptive study engine behind a study session.
//
// A session never runs out: after every answer the engine picks the most
// useful thing to ask next. In priority order:
//
//   1. Re-tests. A card you miss comes back after 3 more cards, then 8, then
//      20, and leaves the queue only after passing all three.
//   2. Mix-ups. If you type another card's answer, that card is asked next to
//      it so you have to tell the two apart.
//   3. The other direction. Once you get a card one way (German -> English),
//      it's asked the other way (English -> German) a few cards later.
//   4. New cards, at a pace set by how you're doing. The engine aims for
//      about 85% correct: well above that it speeds up new material, below it
//      it stops adding and consolidates.
//   5. Fading cards: the ones the memory model predicts you're closest to
//      forgetting, with extra weight for the direction you're weaker in.
//   6. When nothing is due, it reviews ahead, weakest first.
//
// Each card is tracked separately in each direction, so recognising a word and
// producing it are measured, scheduled and analysed independently.

import { isSameAnswer } from "./answer-check";
import {
  type Grade,
  type MemoryState,
  TARGET_RETENTION,
  retrievability,
  review,
} from "./memory-model";

export type Direction = "forward" | "reverse";
export type DirectionSetting = "both" | Direction;
export type NewCardPace = "auto" | "off";

export interface StudyCard {
  id: string;
  front: string;
  back: string;
  notes: string | null;
}

export interface Item {
  key: string;
  card: StudyCard;
  direction: Direction;
  memory: MemoryState | null; // null until first studied in this direction
}

export type PickReason =
  | "retest" // missed recently, checking it stuck
  | "contrast" // asked next to a card it was mixed up with
  | "new" // never studied
  | "new-direction" // known the other way round, now this way
  | "due" // memory model says it's fading
  | "ahead"; // nothing due, reviewing the weakest early

export interface Pick {
  item: Item;
  reason: PickReason;
  recall: number | null; // predicted chance of getting it right
  contrastWith: StudyCard | null;
}

export interface Attempt {
  key: string;
  cardId: string;
  direction: Direction;
  grade: Grade;
  correct: boolean;
  typed: string | null;
  responseMs: number;
  reason: PickReason;
  recallBefore: number | null;
  step: number;
  at: Date;
}

export interface Confusion {
  direction: Direction;
  card: StudyCard; // the card being asked
  other: StudyCard; // the card whose answer was given
  typed: string;
}

export type ChallengeLevel = "push" | "cruise" | "steady" | "consolidate";

export interface Challenge {
  level: ChallengeLevel;
  accuracy: number; // recent, smoothed
  newEvery: number | null; // introduce a new card every N answers
  maxInFlight: number; // cards being re-tested before new ones are added
}

export interface DirectionRecord {
  correct: number;
  total: number;
}

export interface EngineSettings {
  directions: DirectionSetting;
  newCards: NewCardPace;
}

export interface WeakSpot {
  item: Item;
  misses: number;
  attempts: number;
  wrongAnswers: string[];
  source: "session" | "history";
}

export interface SessionStats {
  answered: number;
  tested: number; // answers that tested memory (not first sightings)
  correct: number; // of those tested
  accuracy: number | null;
  introduced: number;
  streak: number;
  byDirection: Record<Direction, DirectionRecord>;
  recent: boolean[]; // last 30 tested answers, oldest first
  due: number;
  unseenCards: number;
  unseenDirections: number;
  solid: number; // card-directions with stability of three weeks or more
  totalItems: number;
}

// Answers until a missed card is re-tested, for each successful re-test
const RETEST_GAPS = [3, 8, 20];
// Each extra miss in a session pushes the next re-test further out (3, 6, 9...
// answers), so stubborn cards can't take over the session. They need a
// different approach, which is what the pit stop is for.
const STUBBORN_EXTRA_GAP = 3;
const STUBBORN_MAX_EXTRA = 12;
const OTHER_DIRECTION_GAP = 4;
const CONTRAST_GAP = 2;
const COOLDOWN_STEPS = 3; // don't show the same card again this soon if avoidable
const AHEAD_COOLDOWN_STEPS = 10;
const RECENT_WINDOW = 12;
export const TARGET_ACCURACY = 0.85;
export const SOLID_STABILITY_DAYS = 21; // remembered for three weeks or more

interface Retest {
  dueStep: number;
  level: number;
  contrastWith: string | null;
}

export function itemKey(cardId: string, direction: Direction): string {
  return `${cardId}:${direction}`;
}

export function otherDirection(direction: Direction): Direction {
  return direction === "forward" ? "reverse" : "forward";
}

export function promptFor(card: StudyCard, direction: Direction): string {
  return direction === "forward" ? card.front : card.back;
}

export function answerFor(card: StudyCard, direction: Direction): string {
  return direction === "forward" ? card.back : card.front;
}

export class StudyEngine {
  settings: EngineSettings;
  readonly history: Attempt[] = [];
  readonly confusions: Confusion[] = [];

  private items = new Map<string, Item>();
  private cards = new Map<string, StudyCard>();
  private order: string[] = []; // card ids, in deck order
  private boosted: string[] = []; // card ids to introduce before the rest
  private retests = new Map<string, Retest>();
  private pendingOther = new Map<string, number>(); // item key -> ready at step
  private misses = new Map<string, number>(); // item key -> misses this session
  private lastShown = new Map<string, number>(); // card id -> step
  private priorByDirection: Record<Direction, DirectionRecord>;
  private step = 0;
  private stepsSinceNew = 0; // so a session opens on what's fading, not new cards
  private introductions = 0;

  constructor(
    cards: StudyCard[],
    memory: { cardId: string; direction: Direction; state: MemoryState }[],
    settings: EngineSettings,
    priorByDirection?: Record<Direction, DirectionRecord>
  ) {
    this.settings = settings;
    this.priorByDirection = priorByDirection ?? {
      forward: { correct: 0, total: 0 },
      reverse: { correct: 0, total: 0 },
    };
    this.addCards(cards, false);
    for (const row of memory) {
      const item = this.items.get(itemKey(row.cardId, row.direction));
      if (item) item.memory = row.state;
    }
  }

  updateSettings(settings: EngineSettings) {
    this.settings = settings;
  }

  // ---------------------------------------------------------------- cards

  addCards(cards: StudyCard[], boost: boolean) {
    for (const card of cards) {
      if (this.cards.has(card.id)) continue;
      this.cards.set(card.id, card);
      this.order.push(card.id);
      for (const direction of ["forward", "reverse"] as const) {
        const key = itemKey(card.id, direction);
        this.items.set(key, { key, card, direction, memory: null });
      }
      if (boost) this.boosted.push(card.id);
    }
  }

  get cardCount(): number {
    return this.cards.size;
  }

  getItem(cardId: string, direction: Direction): Item | undefined {
    return this.items.get(itemKey(cardId, direction));
  }

  private allows(direction: Direction): boolean {
    return this.settings.directions === "both" || this.settings.directions === direction;
  }

  private isUnseen(cardId: string): boolean {
    return (
      !this.items.get(itemKey(cardId, "forward"))!.memory &&
      !this.items.get(itemKey(cardId, "reverse"))!.memory
    );
  }

  // ---------------------------------------------------------------- pace

  /**
   * Answers that test memory. The first sight of a brand-new card is learning,
   * not a test, so it doesn't count: otherwise adding new cards would drag the
   * pace down and choke off new cards.
   */
  private tests(): Attempt[] {
    return this.history.filter((attempt) => attempt.reason !== "new");
  }

  recentAccuracy(): number {
    const recent = this.tests().slice(-RECENT_WINDOW);
    // Smoothed toward the target so a couple of early answers don't swing it
    const priorWeight = 3;
    const correct = recent.filter((a) => a.correct).length;
    return (correct + TARGET_ACCURACY * priorWeight) / (recent.length + priorWeight);
  }

  challenge(): Challenge {
    const accuracy = this.recentAccuracy();
    if (accuracy >= 0.92) return { level: "push", accuracy, newEvery: 2, maxInFlight: 12 };
    if (accuracy >= 0.82) return { level: "cruise", accuracy, newEvery: 4, maxInFlight: 6 };
    if (accuracy >= 0.7) return { level: "steady", accuracy, newEvery: 8, maxInFlight: 3 };
    return { level: "consolidate", accuracy, newEvery: null, maxInFlight: 0 };
  }

  directionAccuracy(direction: Direction): number {
    const prior = this.priorByDirection[direction];
    const session = this.sessionByDirection()[direction];
    const correct = prior.correct + session.correct;
    const total = prior.total + session.total;
    return (correct + TARGET_ACCURACY * 2) / (total + 2);
  }

  /** The direction you're noticeably worse at, if there is one. */
  weakerDirection(): Direction | null {
    if (this.settings.directions !== "both") return null;
    const forward = this.directionAccuracy("forward");
    const reverse = this.directionAccuracy("reverse");
    if (Math.abs(forward - reverse) < 0.08) return null;
    return forward < reverse ? "forward" : "reverse";
  }

  private sessionByDirection(): Record<Direction, DirectionRecord> {
    const result = {
      forward: { correct: 0, total: 0 },
      reverse: { correct: 0, total: 0 },
    };
    for (const attempt of this.tests()) {
      result[attempt.direction].total++;
      if (attempt.correct) result[attempt.direction].correct++;
    }
    return result;
  }

  // ---------------------------------------------------------------- picking

  /** Choose what to ask next. Doesn't change any state. */
  next(now: Date): Pick | null {
    const challenge = this.challenge();
    const lastCard = this.lastCardId();
    const recentlyShown = (cardId: string, within: number) => {
      const shown = this.lastShown.get(cardId);
      return shown !== undefined && this.step - shown < within;
    };
    const eligible = (item: Item) => this.allows(item.direction) && item.card.id !== lastCard;

    // 1-2. Re-tests and mix-ups that are ready
    const readyRetest = this.soonestRetest((r) => r.dueStep <= this.step, eligible, now);
    if (readyRetest) return readyRetest;

    // 3. The other direction of a card just learned
    if (challenge.level !== "consolidate" && this.settings.newCards !== "off") {
      for (const [key, readyStep] of this.pendingOther) {
        const item = this.items.get(key)!;
        if (readyStep > this.step || item.memory || !eligible(item)) continue;
        const source = this.retests.get(itemKey(item.card.id, otherDirection(item.direction)));
        if (source && source.level === 0) continue; // still struggling the first way
        return this.pick(item, "new-direction", now);
      }
    }

    const inFlight = [...this.retests.keys()].filter((key) => this.allows(this.items.get(key)!.direction)).length;
    const canAddNew =
      this.settings.newCards !== "off" &&
      challenge.newEvery !== null &&
      inFlight < challenge.maxInFlight;
    const newItem = canAddNew ? this.nextNewItem(now) : null;

    // 4. New material, interleaved with reviews at the current pace
    if (newItem && this.stepsSinceNew >= challenge.newEvery!) {
      return this.pick(newItem, this.newReason(newItem), now);
    }

    // 5. Fading cards
    const due = this.mostUrgentDue(now, (item) => eligible(item) && !recentlyShown(item.card.id, COOLDOWN_STEPS));
    if (due) return this.pick(due, "due", now);

    // Nothing due: new material doesn't need to wait its turn
    if (newItem) {
      return this.pick(newItem, this.newReason(newItem), now);
    }

    // A re-test that's nearly ready can go a little early
    const nearRetest = this.soonestRetest((r) => r.dueStep - this.step <= 2, eligible, now);
    if (nearRetest) return nearRetest;

    // 6. Review ahead, weakest first. Re-tests keep their spacing rather than
    // filling every gap, or a couple of stubborn cards would take turns
    // forever.
    const notRetesting = (item: Item) => eligible(item) && !this.retests.has(item.key);
    const ahead =
      this.weakestStudied(now, (item) => notRetesting(item) && !recentlyShown(item.card.id, AHEAD_COOLDOWN_STEPS)) ??
      this.weakestStudied(now, (item) => notRetesting(item) && !recentlyShown(item.card.id, COOLDOWN_STEPS));
    if (ahead) return this.pick(ahead, "ahead", now);

    // Tiny decks: early re-tests, then anything studied
    const earlyRetest = this.soonestRetest(() => true, eligible, now);
    if (earlyRetest) return earlyRetest;
    const anyStudied = this.weakestStudied(now, eligible);
    if (anyStudied) return this.pick(anyStudied, "ahead", now);

    // Small decks: anything at all, preferring not to repeat the last card
    const fallback =
      this.firstItem((item) => eligible(item)) ??
      this.firstItem((item) => this.allows(item.direction));
    if (fallback) {
      return this.pick(fallback, fallback.memory ? "ahead" : this.newReason(fallback), now);
    }
    return null;
  }

  private newReason(item: Item): PickReason {
    return this.isUnseen(item.card.id) ? "new" : "new-direction";
  }

  private pick(item: Item, reason: PickReason, now: Date, contrastWith: StudyCard | null = null): Pick {
    return {
      item,
      reason,
      recall: item.memory ? retrievability(item.memory, now) : null,
      contrastWith,
    };
  }

  private soonestRetest(
    ready: (retest: Retest) => boolean,
    eligible: (item: Item) => boolean,
    now: Date
  ): Pick | null {
    let best: { item: Item; retest: Retest } | null = null;
    for (const [key, retest] of this.retests) {
      const item = this.items.get(key)!;
      if (!ready(retest) || !eligible(item)) continue;
      if (!best || retest.dueStep < best.retest.dueStep) best = { item, retest };
    }
    if (!best) return null;
    const contrast = best.retest.contrastWith ? this.cards.get(best.retest.contrastWith) ?? null : null;
    return this.pick(best.item, contrast ? "contrast" : "retest", now, contrast);
  }

  private nextNewItem(now: Date): Item | null {
    const unseen = (cardId: string): Item | null => {
      if (!this.isUnseen(cardId) || this.lastCardId() === cardId) return null;
      // Already queued to come up as a mix-up
      if (this.retests.has(itemKey(cardId, "forward")) || this.retests.has(itemKey(cardId, "reverse"))) {
        return null;
      }
      // A brand-new card starts the easier way round unless you've chosen one
      const direction = this.settings.directions === "both" ? "forward" : this.settings.directions;
      return this.items.get(itemKey(cardId, direction))!;
    };

    for (const cardId of this.boosted) {
      const item = unseen(cardId);
      if (item) return item;
    }

    let brandNew: Item | null = null;
    let otherWay: Item | null = null;
    for (const cardId of this.order) {
      if (!brandNew) brandNew = unseen(cardId);
      if (!otherWay && cardId !== this.lastCardId()) otherWay = this.otherWayCandidate(cardId, now);
      if (brandNew && otherWay) break;
    }

    // Alternate between new words and old words the new way round
    return this.introductions % 2 === 0 ? brandNew ?? otherWay : otherWay ?? brandNew;
  }

  /** A card known one way but never studied the other way (that you'd still recall). */
  private otherWayCandidate(cardId: string, now: Date): Item | null {
    for (const direction of ["reverse", "forward"] as const) {
      if (!this.allows(direction)) continue;
      const item = this.items.get(itemKey(cardId, direction))!;
      const known = this.items.get(itemKey(cardId, otherDirection(direction)))!;
      if (item.memory || !known.memory || this.retests.has(known.key)) continue;
      if (retrievability(known.memory, now) < 0.5) continue;
      return item;
    }
    return null;
  }

  private mostUrgentDue(now: Date, eligible: (item: Item) => boolean): Item | null {
    const weaker = this.weakerDirection();
    let best: Item | null = null;
    let bestScore = -Infinity;
    for (const item of this.items.values()) {
      if (!item.memory || this.retests.has(item.key) || !eligible(item)) continue;
      const recall = retrievability(item.memory, now);
      if (recall >= TARGET_RETENTION) continue;
      const score =
        (1 - recall) +
        (item.direction === weaker ? 0.15 : 0) +
        Math.min(item.memory.lapses, 4) * 0.05;
      if (score > bestScore) {
        best = item;
        bestScore = score;
      }
    }
    return best;
  }

  private weakestStudied(now: Date, eligible: (item: Item) => boolean): Item | null {
    let best: Item | null = null;
    let bestScore = -Infinity;
    for (const item of this.items.values()) {
      if (!item.memory || !eligible(item)) continue;
      const score = 1 - retrievability(item.memory, now) + Math.min(item.memory.lapses, 4) * 0.02;
      if (score > bestScore) {
        best = item;
        bestScore = score;
      }
    }
    return best;
  }

  private firstItem(eligible: (item: Item) => boolean): Item | null {
    for (const item of this.items.values()) if (eligible(item)) return item;
    return null;
  }

  private lastCardId(): string | null {
    return this.history.length ? this.history[this.history.length - 1].cardId : null;
  }

  // ---------------------------------------------------------------- answering

  /** Record an answer. Returns the item's new memory state to save. */
  answer(
    pick: Pick,
    grade: Grade,
    details: { responseMs: number; typed: string | null },
    now: Date
  ): { memory: MemoryState; attempt: Attempt } {
    const { item } = pick;
    const wasNew = item.memory === null;
    const recallBefore = item.memory ? retrievability(item.memory, now) : null;
    item.memory = review(item.memory, grade, now);

    this.step++;
    this.lastShown.set(item.card.id, this.step);
    if (pick.reason === "new" || pick.reason === "new-direction") {
      this.stepsSinceNew = 0;
      this.introductions++;
    } else {
      this.stepsSinceNew++;
    }

    const attempt: Attempt = {
      key: item.key,
      cardId: item.card.id,
      direction: item.direction,
      grade,
      correct: grade >= 2,
      typed: details.typed,
      responseMs: details.responseMs,
      reason: pick.reason,
      recallBefore,
      step: this.step,
      at: now,
    };
    this.history.push(attempt);

    this.scheduleRetest(item, grade, wasNew);
    this.pendingOther.delete(item.key);
    this.queueOtherDirection(item, grade);
    if (!attempt.correct && details.typed) this.detectConfusion(item, details.typed);

    return { memory: item.memory, attempt };
  }

  private scheduleRetest(item: Item, grade: Grade, wasNew: boolean) {
    const existing = this.retests.get(item.key);
    const set = (level: number, extraGap = 0) =>
      this.retests.set(item.key, {
        dueStep: this.step + RETEST_GAPS[level] + extraGap,
        level,
        contrastWith: null,
      });

    if (grade === 1) {
      const misses = (this.misses.get(item.key) ?? 0) + 1;
      this.misses.set(item.key, misses);
      set(0, Math.min((misses - 1) * STUBBORN_EXTRA_GAP, STUBBORN_MAX_EXTRA));
    } else if (existing) {
      // Easy passes, or any pass while you're flying, skip a check
      const step = grade === 4 || this.challenge().level === "push" ? 2 : 1;
      if (grade === 2) set(existing.level);
      else if (existing.level + step >= RETEST_GAPS.length) this.retests.delete(item.key);
      else set(existing.level + step);
    } else if (wasNew) {
      // Confirm new cards stick before trusting them; "easy" means already known
      if (grade === 2) set(0);
      else if (grade === 3) set(1);
    } else if (grade === 2) {
      set(RETEST_GAPS.length - 1);
    }
  }

  private queueOtherDirection(item: Item, grade: Grade) {
    if (this.settings.directions !== "both" || grade < 3) return;
    const other = this.items.get(itemKey(item.card.id, otherDirection(item.direction)))!;
    if (other.memory || this.pendingOther.has(other.key)) return;
    this.pendingOther.set(other.key, this.step + OTHER_DIRECTION_GAP);
  }

  private detectConfusion(item: Item, typed: string) {
    for (const other of this.cards.values()) {
      if (other.id === item.card.id) continue;
      if (!isSameAnswer(typed, answerFor(other, item.direction))) continue;

      // The same mix-up again moves to the end rather than being listed twice
      const repeat = this.confusions.findIndex(
        (c) => c.card.id === item.card.id && c.other.id === other.id && c.direction === item.direction
      );
      if (repeat !== -1) this.confusions.splice(repeat, 1);
      this.confusions.push({ direction: item.direction, card: item.card, other, typed });
      // Ask the card they gave the answer to soon, so the two are compared
      const key = itemKey(other.id, item.direction);
      const existing = this.retests.get(key);
      this.retests.set(key, {
        dueStep: this.step + CONTRAST_GAP,
        level: existing?.level ?? 0,
        contrastWith: item.card.id,
      });
      return;
    }
  }

  // ---------------------------------------------------------------- analysis

  stats(now: Date): SessionStats {
    const byDirection = this.sessionByDirection();
    const tests = this.tests();
    const correct = tests.filter((a) => a.correct).length;
    let streak = 0;
    for (let i = tests.length - 1; i >= 0 && tests[i].correct; i--) streak++;

    let due = 0;
    let unseenDirections = 0;
    let solid = 0;
    let totalItems = 0;
    for (const item of this.items.values()) {
      if (!this.allows(item.direction)) continue;
      totalItems++;
      if (!item.memory) unseenDirections++;
      else {
        if (retrievability(item.memory, now) < TARGET_RETENTION) due++;
        if (item.memory.stability >= SOLID_STABILITY_DAYS) solid++;
      }
    }
    const unseenCards = this.order.filter((id) => this.isUnseen(id)).length;

    return {
      answered: this.history.length,
      tested: tests.length,
      correct,
      accuracy: tests.length ? correct / tests.length : null,
      introduced: this.history.filter((a) => a.reason === "new" || a.reason === "new-direction").length,
      streak,
      byDirection,
      recent: tests.slice(-30).map((a) => a.correct),
      due,
      unseenCards,
      unseenDirections,
      solid,
      totalItems,
    };
  }

  /** Cards that aren't sticking: missed this session, or missed often over time. */
  weakSpots(limit = 10): WeakSpot[] {
    const byKey = new Map<string, WeakSpot>();
    const lastCorrect = new Map<string, boolean>();
    for (const attempt of this.tests()) {
      lastCorrect.set(attempt.key, attempt.correct);
      let spot = byKey.get(attempt.key);
      if (!spot) {
        spot = { item: this.items.get(attempt.key)!, misses: 0, attempts: 0, wrongAnswers: [], source: "session" };
        byKey.set(attempt.key, spot);
      }
      spot.attempts++;
      if (!attempt.correct) {
        spot.misses++;
        const typed = attempt.typed?.trim();
        if (typed && !spot.wrongAnswers.includes(typed)) spot.wrongAnswers.push(typed);
      }
    }

    const session = [...byKey.values()]
      .filter((spot) => spot.misses >= 2 || (spot.misses >= 1 && !lastCorrect.get(spot.item.key)))
      .sort((a, b) => b.misses / b.attempts - a.misses / a.attempts || b.misses - a.misses);

    const seen = new Set(session.map((spot) => spot.item.key));
    const history = [...this.items.values()]
      .filter((item) => item.memory && item.memory.lapses >= 3 && !seen.has(item.key) && this.allows(item.direction))
      .sort((a, b) => b.memory!.lapses - a.memory!.lapses)
      .map<WeakSpot>((item) => ({
        item,
        misses: item.memory!.lapses,
        attempts: item.memory!.reps,
        wrongAnswers: [],
        source: "history",
      }));

    return [...session, ...history].slice(0, limit);
  }

  /** How many cards are currently being re-tested after a miss. */
  get inFlight(): number {
    return this.retests.size;
  }
}
