// Memory model: tracks how well one card is known in one direction.
//
// Based on FSRS (Free Spaced Repetition Scheduler), which models memory with
// three numbers:
//   - stability:      days until recall probability falls to 90%
//   - difficulty:     1 (easy) to 10 (hard), how slowly stability grows
//   - retrievability: the chance of recalling the card right now, which decays
//                     with time since the last review
//
// Unlike SM-2, this gives a recall probability for every card at any moment,
// which is what lets the study engine find the cards you're about to forget.
// Parameters are FSRS-5's published defaults.

export type Grade = 1 | 2 | 3 | 4; // again, hard, good, easy

export interface MemoryState {
  stability: number; // days
  difficulty: number; // 1-10
  reps: number;
  lapses: number;
  lastReview: Date;
  due: Date;
}

const W = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575,
  0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655,
  0.6621,
];

// Same-day reviews grow stability less the more stable a card already is, so
// drilling a card several times in one sitting can't inflate it into a
// months-long interval. (FSRS-6 adds the same damping.)
const SAME_DAY_DAMPING = 0.1542;

const DECAY = -0.5;
const FACTOR = 19 / 81; // makes retrievability exactly 0.9 when elapsed = stability

export const TARGET_RETENTION = 0.9;
const MIN_STABILITY = 0.01;
const MAX_STABILITY = 36500;
const DAY_MS = 24 * 60 * 60 * 1000;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function elapsedDays(from: Date, to: Date): number {
  return Math.max(0, (to.getTime() - from.getTime()) / DAY_MS);
}

/** Probability (0-1) of recalling a card `elapsed` days after its last review. */
export function forgettingCurve(elapsed: number, stability: number): number {
  return Math.pow(1 + (FACTOR * elapsed) / stability, DECAY);
}

export function retrievability(state: MemoryState, now: Date): number {
  return forgettingCurve(elapsedDays(state.lastReview, now), state.stability);
}

/** Days until recall probability drops to the target retention. */
export function intervalDays(stability: number, retention = TARGET_RETENTION): number {
  return (stability / FACTOR) * (Math.pow(retention, 1 / DECAY) - 1);
}

function initialStability(grade: Grade): number {
  return Math.max(W[grade - 1], 0.1);
}

function initialDifficulty(grade: Grade): number {
  return clamp(W[4] - Math.exp(W[5] * (grade - 1)) + 1, 1, 10);
}

function nextDifficulty(difficulty: number, grade: Grade): number {
  const delta = -W[6] * (grade - 3);
  // Changes shrink as difficulty approaches 10 so it can't run away
  const damped = difficulty + (delta * (10 - difficulty)) / 9;
  // Drift back toward the default so one bad day isn't permanent
  const reverted = W[7] * initialDifficulty(4) + (1 - W[7]) * damped;
  return clamp(reverted, 1, 10);
}

function recallStability(
  difficulty: number,
  stability: number,
  r: number,
  grade: Grade
): number {
  const hardPenalty = grade === 2 ? W[15] : 1;
  const easyBonus = grade === 4 ? W[16] : 1;
  return (
    stability *
    (1 +
      Math.exp(W[8]) *
        (11 - difficulty) *
        Math.pow(stability, -W[9]) *
        (Math.exp((1 - r) * W[10]) - 1) *
        hardPenalty *
        easyBonus)
  );
}

function forgetStability(difficulty: number, stability: number, r: number): number {
  const next =
    W[11] *
    Math.pow(difficulty, -W[12]) *
    (Math.pow(stability + 1, W[13]) - 1) *
    Math.exp((1 - r) * W[14]);
  return Math.min(next, stability);
}

function sameDayStability(stability: number, grade: Grade): number {
  let growth =
    Math.exp(W[17] * (grade - 3 + W[18])) * Math.pow(stability, -SAME_DAY_DAMPING);
  if (grade >= 3) growth = Math.max(growth, 1);
  return stability * growth;
}

function withDue(
  stability: number,
  difficulty: number,
  reps: number,
  lapses: number,
  now: Date
): MemoryState {
  const s = clamp(stability, MIN_STABILITY, MAX_STABILITY);
  return {
    stability: s,
    difficulty,
    reps,
    lapses,
    lastReview: now,
    due: new Date(now.getTime() + intervalDays(s) * DAY_MS),
  };
}

/**
 * Apply one review. `state` is null the first time a card is seen in this
 * direction.
 */
export function review(state: MemoryState | null, grade: Grade, now: Date): MemoryState {
  if (!state) {
    return withDue(
      initialStability(grade),
      initialDifficulty(grade),
      1,
      grade === 1 ? 1 : 0,
      now
    );
  }

  const elapsed = elapsedDays(state.lastReview, now);
  const r = forgettingCurve(elapsed, state.stability);
  const difficulty = nextDifficulty(state.difficulty, grade);
  const lapses = state.lapses + (grade === 1 ? 1 : 0);

  let stability: number;
  if (elapsed < 1) {
    stability = sameDayStability(state.stability, grade);
  } else if (grade === 1) {
    stability = forgetStability(state.difficulty, state.stability, r);
  } else {
    stability = recallStability(state.difficulty, state.stability, r, grade);
  }

  return withDue(stability, difficulty, state.reps + 1, lapses, now);
}

/** What each grade would do to this card, for showing intervals on the buttons. */
export function previewIntervals(
  state: MemoryState | null,
  now: Date
): Record<Grade, number> {
  return {
    1: intervalDays(review(state, 1, now).stability),
    2: intervalDays(review(state, 2, now).stability),
    3: intervalDays(review(state, 3, now).stability),
    4: intervalDays(review(state, 4, now).stability),
  };
}

export function formatInterval(days: number): string {
  const minutes = days * 24 * 60;
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))}m`;
  const hours = minutes / 60;
  if (hours < 24) return `${Math.round(hours)}h`;
  if (days < 30) return `${Math.round(days)}d`;
  if (days < 365) return `${Math.round(days / 30)}mo`;
  return `${(days / 365).toFixed(1)}y`;
}

