import { describe, expect, it } from "vitest";
import {
  formatInterval,
  intervalDays,
  previewIntervals,
  retrievability,
  review,
} from "./memory-model";

const DAY = 24 * 60 * 60 * 1000;
const start = new Date("2026-01-01T09:00:00Z");
const later = (days: number) => new Date(start.getTime() + days * DAY);

describe("memory model", () => {
  it("schedules the next review when recall falls to 90%", () => {
    const state = review(null, 3, start);
    expect(retrievability(state, state.due)).toBeCloseTo(0.9, 5);
    expect(intervalDays(state.stability)).toBeCloseTo(state.stability, 5);
  });

  it("decays recall over time", () => {
    const state = review(null, 3, start);
    expect(retrievability(state, start)).toBe(1);
    expect(retrievability(state, later(1))).toBeGreaterThan(retrievability(state, later(10)));
  });

  it("orders first-review grades from again to easy", () => {
    const [again, hard, good, easy] = ([1, 2, 3, 4] as const).map((g) => review(null, g, start));
    expect(again.stability).toBeLessThan(hard.stability);
    expect(hard.stability).toBeLessThan(good.stability);
    expect(good.stability).toBeLessThan(easy.stability);
    expect(again.difficulty).toBeGreaterThan(easy.difficulty);
    expect(again.lapses).toBe(1);
  });

  it("grows stability on a successful review and shrinks it on a lapse", () => {
    const learned = review(null, 3, start);
    const recalled = review(learned, 3, learned.due);
    const forgotten = review(learned, 1, learned.due);
    expect(recalled.stability).toBeGreaterThan(learned.stability * 2);
    expect(forgotten.stability).toBeLessThan(learned.stability);
    expect(forgotten.lapses).toBe(1);
    expect(recalled.reps).toBe(2);
  });

  it("rewards remembering a card late more than early", () => {
    const learned = review(null, 3, start);
    const early = review(learned, 3, later(1.5));
    const late = review(learned, 3, later(10));
    expect(late.stability).toBeGreaterThan(early.stability);
  });

  it("keeps same-day drilling from inflating intervals", () => {
    let state = review(null, 3, start);
    for (let i = 1; i <= 10; i++) {
      state = review(state, 3, new Date(start.getTime() + i * 5 * 60 * 1000));
    }
    expect(state.stability).toBeLessThan(15);
  });

  it("previews an interval for each grade", () => {
    const preview = previewIntervals(review(null, 3, start), later(3));
    expect(preview[1]).toBeLessThan(preview[2]);
    expect(preview[3]).toBeLessThan(preview[4]);
  });

  it("formats intervals", () => {
    expect(formatInterval(5 / (24 * 60))).toBe("5m");
    expect(formatInterval(0.25)).toBe("6h");
    expect(formatInterval(12)).toBe("12d");
    expect(formatInterval(90)).toBe("3mo");
  });
});
