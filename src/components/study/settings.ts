import type { Direction, DirectionSetting, NewCardPace } from "@/lib/study-engine";

// "auto" types answers when producing the language you're learning and flips
// cards when recognising it
export type AnswerStyle = "auto" | "type" | "reveal";

export interface StudySettings {
  directions: DirectionSetting;
  newCards: NewCardPace;
  answerStyle: AnswerStyle;
}

export const DEFAULT_SETTINGS: StudySettings = {
  directions: "both",
  newCards: "auto",
  answerStyle: "auto",
};

const storageKey = (deckId: string) => `autobahn:study-settings:${deckId}`;

export function loadSettings(deckId: string): StudySettings {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey(deckId)) || "{}");
    return {
      directions: ["both", "forward", "reverse"].includes(stored.directions)
        ? stored.directions
        : DEFAULT_SETTINGS.directions,
      newCards: ["auto", "off"].includes(stored.newCards)
        ? stored.newCards
        : DEFAULT_SETTINGS.newCards,
      answerStyle: ["auto", "type", "reveal"].includes(stored.answerStyle)
        ? stored.answerStyle
        : DEFAULT_SETTINGS.answerStyle,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(deckId: string, settings: StudySettings) {
  try {
    localStorage.setItem(storageKey(deckId), JSON.stringify(settings));
  } catch {
    // Private browsing or storage full: settings just won't persist
  }
}

export function answerMode(style: AnswerStyle, direction: Direction): "type" | "reveal" {
  if (style === "auto") return direction === "reverse" ? "type" : "reveal";
  return style;
}
