import { describe, expect, it } from "vitest";
import { answerAlternatives, checkAnswer, isSameAnswer } from "./answer-check";

const SLOW = 60_000;

describe("checkAnswer", () => {
  it("accepts exact answers regardless of case and punctuation", () => {
    expect(checkAnswer("Guten Morgen", "guten Morgen!", SLOW).verdict).toBe("correct");
    expect(checkAnswer("  wie geht's ", "Wie geht's?", SLOW).verdict).toBe("correct");
  });

  it("treats missing accents as close", () => {
    const result = checkAnswer("uber", "über", SLOW);
    expect(result).toMatchObject({ verdict: "close", reason: "accents", suggestedGrade: 2 });
    expect(checkAnswer("strasse", "Straße", SLOW).reason).toBe("accents");
  });

  it("treats a missing or wrong article as close", () => {
    expect(checkAnswer("Haus", "das Haus", SLOW)).toMatchObject({ verdict: "close", reason: "article" });
    expect(checkAnswer("der Haus", "das Haus", SLOW)).toMatchObject({ verdict: "close", reason: "article" });
  });

  it("doesn't penalise a missing English 'to'", () => {
    expect(checkAnswer("go", "to go", SLOW).verdict).toBe("correct");
  });

  it("allows small typos in longer answers only", () => {
    expect(checkAnswer("Entschuldigng", "Entschuldigung", SLOW)).toMatchObject({ verdict: "close", reason: "typo" });
    expect(checkAnswer("Hand", "Hund", SLOW).verdict).toBe("wrong");
  });

  it("fails empty and unrelated answers", () => {
    expect(checkAnswer("", "Hund", SLOW)).toMatchObject({ verdict: "wrong", suggestedGrade: 1 });
    expect(checkAnswer("Katze", "Hund", SLOW).verdict).toBe("wrong");
  });

  it("suggests easy for quick correct answers", () => {
    expect(checkAnswer("Hund", "Hund", 1500).suggestedGrade).toBe(4);
    expect(checkAnswer("Hund", "Hund", SLOW).suggestedGrade).toBe(3);
  });

  it("accepts any listed alternative", () => {
    expect(checkAnswer("home", "house; home", SLOW).verdict).toBe("correct");
    expect(checkAnswer("home", "house, home", SLOW).verdict).toBe("correct");
    expect(checkAnswer("go", "(to) go", SLOW).verdict).toBe("correct");
  });
});

describe("answerAlternatives", () => {
  it("doesn't split sentences on commas", () => {
    expect(answerAlternatives("Hello, how are you?")).toEqual(["Hello, how are you?"]);
  });

  it("makes bracketed notes optional", () => {
    expect(answerAlternatives("Haus (n.)")).toContain("Haus");
  });
});

describe("isSameAnswer", () => {
  it("matches another card's answer ignoring accents but not typos", () => {
    expect(isSameAnswer("uber", "über")).toBe(true);
    expect(isSameAnswer("Entschuldigng", "Entschuldigung")).toBe(false);
  });
});
