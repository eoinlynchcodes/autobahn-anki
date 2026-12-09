// Grades a typed answer against a card's expected answer.
//
// "close" catches the near-misses that deserve partial credit (and a second
// look) rather than a fail: missing accents, a missing or wrong article, or a
// small typo.

import type { Grade } from "./memory-model";

export type Verdict = "correct" | "close" | "wrong";
export type CloseReason = "accents" | "article" | "typo";

export interface AnswerCheck {
  verdict: Verdict;
  reason: CloseReason | null;
  suggestedGrade: Grade;
}

const ARTICLES = new Set([
  // en, de, fr, es, it, pt
  "the", "a", "an",
  "der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einem", "einer", "eines",
  "le", "la", "les", "un", "une",
  "el", "los", "las", "una",
  "il", "lo", "gli", "i", "uno",
  "o", "os", "as", "um", "uma",
]);

const SENTENCE_PUNCTUATION = /[.?!¿¡]/;

/** Lowercase, drop punctuation, collapse whitespace. Keeps accents. */
export function normalize(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[.,!?¿¡;:"“”„«»()[\]{}…–—]/g, " ")
    .replace(/(^|\s)'|'(\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripAccents(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ß/g, "ss")
    .normalize("NFC");
}

function stripArticles(text: string): string {
  // Elided French articles: l'eau -> eau
  const words = text.replace(/\bl'/g, "").split(" ");
  return words.filter((word) => !ARTICLES.has(word)).join(" ");
}

function stripInfinitiveTo(text: string): string {
  return text.startsWith("to ") ? text.slice(3) : text;
}

/**
 * Every answer the card accepts. "house; home" and "house / home" give two
 * answers; "house, home" too when the parts are short words rather than a
 * sentence. Bracketed notes are optional: "(to) go" accepts "go" and "to go".
 */
export function answerAlternatives(expected: string): string[] {
  const parts = expected
    .split(/[;/|\n]/)
    .flatMap((part) => {
      const pieces = part.split(",").map((piece) => piece.trim());
      const isWordList =
        pieces.length > 1 &&
        !SENTENCE_PUNCTUATION.test(part) &&
        pieces.every((piece) => piece && piece.split(/\s+/).length <= 3);
      return isWordList ? [part, ...pieces] : [part];
    })
    .map((part) => part.trim())
    .filter(Boolean);

  const results = new Set<string>();
  for (const part of parts) {
    results.add(part);
    if (/[([]/.test(part)) {
      results.add(part.replace(/\s*[([][^)\]]*[)\]]\s*/g, " ").trim());
      results.add(part.replace(/[()[\]]/g, "").trim());
    }
  }
  return [...results].filter(Boolean);
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[b.length];
}

function allowedTypos(length: number): number {
  if (length <= 4) return 0;
  if (length <= 8) return 1;
  return Math.max(2, Math.floor(length * 0.15));
}

function compareOne(
  typed: string,
  expected: string,
  allowTypos: boolean
): { verdict: Verdict; reason: CloseReason | null } {
  const t = normalize(typed);
  const e = normalize(expected);
  if (!e) return { verdict: "wrong", reason: null };
  if (t === e || stripInfinitiveTo(t) === stripInfinitiveTo(e)) {
    return { verdict: "correct", reason: null };
  }

  const tPlain = stripAccents(t);
  const ePlain = stripAccents(e);
  if (tPlain === ePlain) return { verdict: "close", reason: "accents" };

  if (stripArticles(t) === stripArticles(e) && stripArticles(e)) {
    return { verdict: "close", reason: "article" };
  }
  if (stripArticles(tPlain) === stripArticles(ePlain) && stripArticles(ePlain)) {
    return { verdict: "close", reason: "accents" };
  }

  if (allowTypos) {
    const distance = levenshtein(tPlain, ePlain);
    if (distance <= allowedTypos(ePlain.length)) {
      return { verdict: "close", reason: "typo" };
    }
  }
  return { verdict: "wrong", reason: null };
}

const VERDICT_RANK: Record<Verdict, number> = { correct: 2, close: 1, wrong: 0 };

/** Grade a typed answer. `responseMs` turns a quick correct answer into "easy". */
export function checkAnswer(
  typed: string,
  expected: string,
  responseMs: number
): AnswerCheck {
  if (!normalize(typed)) {
    return { verdict: "wrong", reason: null, suggestedGrade: 1 };
  }

  let best: { verdict: Verdict; reason: CloseReason | null } = {
    verdict: "wrong",
    reason: null,
  };
  for (const alternative of answerAlternatives(expected)) {
    const result = compareOne(typed, alternative, true);
    if (VERDICT_RANK[result.verdict] > VERDICT_RANK[best.verdict]) best = result;
    if (best.verdict === "correct") break;
  }

  let suggestedGrade: Grade = 1;
  if (best.verdict === "close") suggestedGrade = 2;
  if (best.verdict === "correct") {
    // Allow time to type: about 120ms a character on top of a 2.5s think
    const quick = responseMs <= 2500 + 120 * normalize(expected).length;
    suggestedGrade = quick ? 4 : 3;
  }
  return { ...best, suggestedGrade };
}

/**
 * Whether a typed answer is really another card's answer, ignoring accents
 * and articles but not typos. Used to spot mix-ups between cards.
 */
export function isSameAnswer(typed: string, expected: string): boolean {
  return answerAlternatives(expected).some(
    (alternative) => compareOne(typed, alternative, false).verdict !== "wrong"
  );
}
