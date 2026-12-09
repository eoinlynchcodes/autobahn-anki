"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import AppShell from "@/components/app-shell";
import StudySession from "@/components/study/study-session";
import {
  type StudySettings,
  loadSettings,
  saveSettings,
} from "@/components/study/settings";
import type { MemoryState } from "@/lib/memory-model";
import {
  type Attempt,
  type Direction,
  type DirectionRecord,
  StudyEngine,
  type StudyCard,
} from "@/lib/study-engine";
import { createClient } from "@/lib/supabase/client";
import { fetchAll, isMissingTable } from "@/lib/supabase/fetch-all";
import type { CardMemoryRow, Deck } from "@/lib/types";

// Recent answers used to judge which direction is weaker before this session
const HISTORY_FOR_PRIORS = 500;

type LoadState =
  | { status: "loading" }
  | { status: "needs-migration" }
  | { status: "error" }
  | { status: "ready"; deck: Deck; engine: StudyEngine; settings: StudySettings; userId: string };

interface ReviewInsert {
  user_id: string;
  deck_id: string;
  card_id: string;
  direction: Direction;
  grade: number;
  correct: boolean;
  reason: string;
  response_ms: number;
  typed_answer: string | null;
  recall_before: number | null;
  reviewed_at: string;
}

function toMemoryState(row: CardMemoryRow): MemoryState {
  return {
    stability: row.stability,
    difficulty: row.difficulty,
    reps: row.reps,
    lapses: row.lapses,
    lastReview: new Date(row.last_review),
    due: new Date(row.due),
  };
}

export default function StudyPage() {
  const params = useParams();
  const router = useRouter();
  const deckId = params.deckId as string;
  const [supabase] = useState(() => createClient());
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [syncError, setSyncError] = useState<string | null>(null);

  // Answers are saved in order, one batch at a time. Anything that fails to
  // save is retried with the next answer.
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const pendingMemory = useRef(new Map<string, CardMemoryRow>());
  const pendingReviews = useRef<ReviewInsert[]>([]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) {
          router.push("/login");
          return;
        }

        const { data: deck } = await supabase
          .from("decks")
          .select("*")
          .eq("id", deckId)
          .single();
        if (!deck) {
          router.push("/dashboard");
          return;
        }

        const [cards, memory, log] = await Promise.all([
          fetchAll<StudyCard>((from, to) =>
            supabase
              .from("cards")
              .select("id, front, back, notes")
              .eq("deck_id", deckId)
              .order("created_at")
              .order("id")
              .range(from, to)
          ),
          fetchAll<CardMemoryRow>((from, to) =>
            supabase
              .from("card_memory")
              .select("*")
              .eq("deck_id", deckId)
              .order("card_id")
              .order("direction")
              .range(from, to)
          ),
          supabase
            .from("review_log")
            .select("direction, correct, reason")
            .eq("deck_id", deckId)
            .order("reviewed_at", { ascending: false })
            .limit(HISTORY_FOR_PRIORS),
        ]);
        if (log.error) throw log.error;

        const prior: Record<Direction, DirectionRecord> = {
          forward: { correct: 0, total: 0 },
          reverse: { correct: 0, total: 0 },
        };
        for (const row of log.data ?? []) {
          if (row.reason === "new") continue; // first sightings aren't tests
          const record = prior[row.direction as Direction];
          if (!record) continue;
          record.total++;
          if (row.correct) record.correct++;
        }

        const settings = loadSettings(deckId);
        const engine = new StudyEngine(
          cards,
          memory.map((row) => ({
            cardId: row.card_id,
            direction: row.direction,
            state: toMemoryState(row),
          })),
          { directions: settings.directions, newCards: settings.newCards },
          prior
        );
        if (!cancelled) {
          setState({ status: "ready", deck, engine, settings, userId: user.id });
        }
      } catch (error) {
        if (cancelled) return;
        console.error("Failed to load study session:", error);
        setState({ status: isMissingTable(error) ? "needs-migration" : "error" });
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [deckId, supabase, router]);

  const flushSaves = useCallback(() => {
    saveQueue.current = saveQueue.current.then(async () => {
      const memoryRows = [...pendingMemory.current.values()];
      const reviewRows = pendingReviews.current;
      if (memoryRows.length === 0 && reviewRows.length === 0) return;
      pendingMemory.current = new Map();
      pendingReviews.current = [];

      let memoryFailed = false;
      let reviewsFailed = false;
      try {
        const [memoryResult, reviewResult] = await Promise.all([
          memoryRows.length
            ? supabase.from("card_memory").upsert(memoryRows, { onConflict: "card_id,direction" })
            : { error: null },
          reviewRows.length ? supabase.from("review_log").insert(reviewRows) : { error: null },
        ]);
        memoryFailed = !!memoryResult.error;
        reviewsFailed = !!reviewResult.error;
        if (memoryResult.error) console.error("Saving card memory failed:", memoryResult.error);
        if (reviewResult.error) console.error("Saving review log failed:", reviewResult.error);
      } catch (error) {
        console.error("Saving answers failed:", error);
        memoryFailed = reviewsFailed = true;
      }

      if (memoryFailed) {
        // Keep the newer state if the card was answered again in the meantime
        for (const row of memoryRows) {
          const key = `${row.card_id}:${row.direction}`;
          if (!pendingMemory.current.has(key)) pendingMemory.current.set(key, row);
        }
      }
      if (reviewsFailed) pendingReviews.current.unshift(...reviewRows);
      setSyncError(
        memoryFailed || reviewsFailed
          ? "Some answers haven't saved yet. They'll retry with your next answer. Check your connection."
          : null
      );
    });
  }, [supabase]);

  const onAnswer = useCallback(
    (attempt: Attempt, memory: MemoryState) => {
      if (state.status !== "ready") return;
      const { deck, userId } = state;
      pendingMemory.current.set(attempt.key, {
        card_id: attempt.cardId,
        direction: attempt.direction,
        user_id: userId,
        deck_id: deck.id,
        stability: memory.stability,
        difficulty: memory.difficulty,
        reps: memory.reps,
        lapses: memory.lapses,
        last_review: memory.lastReview.toISOString(),
        due: memory.due.toISOString(),
      });
      pendingReviews.current.push({
        user_id: userId,
        deck_id: deck.id,
        card_id: attempt.cardId,
        direction: attempt.direction,
        grade: attempt.grade,
        correct: attempt.correct,
        reason: attempt.reason,
        response_ms: attempt.responseMs,
        typed_answer: attempt.typed?.trim() || null,
        recall_before: attempt.recallBefore,
        reviewed_at: attempt.at.toISOString(),
      });
      flushSaves();
    },
    [state, flushSaves]
  );

  const onSaveToNotebook = useCallback(
    async (card: StudyCard) => {
      if (state.status !== "ready") return false;
      const { error } = await supabase.from("notebook").insert({
        user_id: state.userId,
        term: card.front,
        translation: card.back,
        notes: card.notes,
        language_from: state.deck.source_language,
        language_to: state.deck.target_language,
        source_card_id: card.id,
      });
      return !error;
    },
    [state, supabase]
  );

  const onSettingsChange = useCallback(
    (settings: StudySettings) => saveSettings(deckId, settings),
    [deckId]
  );

  return (
    <AppShell>
      {state.status === "loading" && (
        <div className="text-center text-gray-500 py-12">Loading...</div>
      )}

      {state.status === "needs-migration" && (
        <div className="max-w-xl mx-auto py-10">
          <h1 className="text-2xl font-bold mb-2">One database update needed</h1>
          <p className="text-gray-600">
            Studying now tracks each card in both directions, which needs two new
            tables. In the Supabase SQL Editor, run{" "}
            <code className="text-sm bg-gray-100 px-1.5 py-0.5 rounded">
              src/lib/supabase/migrations/001_adaptive_study.sql
            </code>
            , then reload this page. Your existing progress carries over.
          </p>
        </div>
      )}

      {state.status === "error" && (
        <div className="max-w-xl mx-auto py-10 text-center">
          <h1 className="text-2xl font-bold mb-2">Couldn&apos;t load this deck</h1>
          <p className="text-gray-500">Check your connection and try again.</p>
          <button
            onClick={() => window.location.reload()}
            className="mt-6 bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700 transition"
          >
            Reload
          </button>
        </div>
      )}

      {state.status === "ready" && (
        <StudySession
          deck={state.deck}
          engine={state.engine}
          initialSettings={state.settings}
          syncError={syncError}
          onSettingsChange={onSettingsChange}
          onAnswer={onAnswer}
          onSaveToNotebook={onSaveToNotebook}
        />
      )}
    </AppShell>
  );
}
