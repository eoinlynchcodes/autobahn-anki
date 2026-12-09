export interface Deck {
  id: string;
  user_id: string;
  name: string;
  description: string | null;
  source_language: string;
  target_language: string;
  created_at: string;
  updated_at: string;
}

export interface Card {
  id: string;
  deck_id: string;
  user_id: string;
  front: string;
  back: string;
  notes: string | null;
  ease_factor: number;
  interval: number;
  repetitions: number;
  next_review: string;
  last_reviewed: string | null;
  created_at: string;
}

export interface NotebookEntry {
  id: string;
  user_id: string;
  term: string;
  translation: string;
  language_from: string;
  language_to: string;
  notes: string | null;
  source_card_id: string | null;
  created_at: string;
}

export type Direction = "forward" | "reverse"; // front -> back, back -> front

// How well one card is known in one direction (see lib/memory-model.ts)
export interface CardMemoryRow {
  card_id: string;
  direction: Direction;
  user_id: string;
  deck_id: string;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  last_review: string;
  due: string;
}

export interface ReviewLogRow {
  id: string;
  user_id: string;
  deck_id: string;
  card_id: string;
  direction: Direction;
  grade: number;
  correct: boolean;
  reason: string;
  response_ms: number | null;
  typed_answer: string | null;
  recall_before: number | null;
  reviewed_at: string;
}
