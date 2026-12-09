import { languageName } from "@/lib/languages";
import {
  type ChallengeLevel,
  type Direction,
  type Pick,
  promptFor,
} from "@/lib/study-engine";

export interface DeckLanguages {
  source_language: string; // the language you speak, on the back of cards
  target_language: string; // the language you're learning, on the front
}

/** "German → English" for front -> back, "English → German" for back -> front. */
export function directionLabel(deck: DeckLanguages, direction: Direction): string {
  const target = languageName(deck.target_language);
  const source = languageName(deck.source_language);
  return direction === "forward" ? `${target} → ${source}` : `${source} → ${target}`;
}

/** The language an answer in this direction is written in. */
export function answerLanguage(deck: DeckLanguages, direction: Direction): string {
  return languageName(direction === "forward" ? deck.source_language : deck.target_language);
}

export const CHALLENGE: Record<
  ChallengeLevel,
  { label: string; description: string; className: string }
> = {
  push: {
    label: "Pushing",
    description:
      "You're above the 85% sweet spot, so new cards are coming in fast and re-tests clear sooner.",
    className: "bg-emerald-100 text-emerald-800",
  },
  cruise: {
    label: "Cruising",
    description: "Right around the 85% sweet spot. A new card every few answers.",
    className: "bg-blue-100 text-blue-800",
  },
  steady: {
    label: "Steadying",
    description: "A few misses lately, so fewer new cards until things settle.",
    className: "bg-amber-100 text-amber-800",
  },
  consolidate: {
    label: "Consolidating",
    description:
      "Lots of misses, so no new cards until you're getting most of these right again.",
    className: "bg-rose-100 text-rose-800",
  },
};

export function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function reasonLabel(
  pick: Pick
): { label: string; detail: string | null; className: string } {
  const recall = pick.recall === null ? null : `${percent(pick.recall)} chance you remember`;
  switch (pick.reason) {
    case "retest":
      return {
        label: "Re-test",
        detail: "You missed this recently. Checking it's stuck.",
        className: "bg-rose-50 text-rose-700",
      };
    case "contrast":
      return {
        label: "Mix-up check",
        detail: pick.contrastWith
          ? `You mixed this up with “${promptFor(pick.contrastWith, pick.item.direction)}”.`
          : "You mixed this up with another card.",
        className: "bg-purple-50 text-purple-700",
      };
    case "new":
      return {
        label: "New card",
        detail: "Have a guess. It's fine not to know it yet.",
        className: "bg-emerald-50 text-emerald-700",
      };
    case "new-direction":
      return {
        label: "Now the other way",
        detail: "You know this one the other way round.",
        className: "bg-emerald-50 text-emerald-700",
      };
    case "due":
      return { label: "Review", detail: recall, className: "bg-blue-50 text-blue-700" };
    case "ahead":
      return {
        label: "Reviewing ahead",
        detail: recall,
        className: "bg-gray-100 text-gray-600",
      };
  }
}
