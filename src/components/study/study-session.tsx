"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { type AnswerCheck, checkAnswer } from "@/lib/answer-check";
import {
  type Grade,
  type MemoryState,
  formatInterval,
  previewIntervals,
} from "@/lib/memory-model";
import {
  type Attempt,
  type Pick,
  type StudyCard,
  type StudyEngine,
  type WeakSpot,
  answerFor,
  promptFor,
} from "@/lib/study-engine";
import GrammarHelp from "./grammar-help";
import {
  CHALLENGE,
  type DeckLanguages,
  answerLanguage,
  directionLabel,
  percent,
  reasonLabel,
} from "./labels";
import NotebookButton from "./notebook-button";
import PitStop, { type CoachState } from "./pit-stop";
import { type StudySettings, answerMode } from "./settings";

const GENERATE_COUNT = 10;
// Suggest a pit stop once this many cards aren't sticking...
const NUDGE_WEAK_SPOTS = 3;
// ...and it's been at least this many answers since the last one
const NUDGE_MIN_ANSWERS = 15;

const GRADES: { grade: Grade; label: string; className: string }[] = [
  { grade: 1, label: "Again", className: "bg-red-500" },
  { grade: 2, label: "Hard", className: "bg-orange-500" },
  { grade: 3, label: "Good", className: "bg-green-500" },
  { grade: 4, label: "Easy", className: "bg-blue-500" },
];

const CLOSE_REASONS = {
  accents: "Almost: check the accents",
  article: "Almost: check the article",
  typo: "Almost: small typo",
};

interface Props {
  deck: DeckLanguages & { id: string; name: string };
  engine: StudyEngine;
  initialSettings: StudySettings;
  syncError: string | null;
  onSettingsChange: (settings: StudySettings) => void;
  onAnswer: (attempt: Attempt, memory: MemoryState) => void;
  onSaveToNotebook: (card: StudyCard) => Promise<boolean>;
}

export default function StudySession({
  deck,
  engine,
  initialSettings,
  syncError,
  onSettingsChange,
  onAnswer,
  onSaveToNotebook,
}: Props) {
  const [settings, setSettings] = useState(initialSettings);
  const [pick, setPick] = useState<Pick | null>(() => engine.next(new Date()));
  const [answered, setAnswered] = useState(false);
  const [typed, setTyped] = useState("");
  const [check, setCheck] = useState<AnswerCheck | null>(null);
  const [intervals, setIntervals] = useState<Record<Grade, number> | null>(null);
  const [paused, setPaused] = useState(false);
  const [lastPitStopAt, setLastPitStopAt] = useState(0);
  const [coach, setCoach] = useState<CoachState>({ status: "idle" });
  const [generating, setGenerating] = useState(false);
  const [generateMessage, setGenerateMessage] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  // Bumped whenever the engine changes in a way the screen should show
  const [, setVersion] = useState(0);

  const questionStart = useRef(0);
  const responseMs = useRef(0);
  const settingsChanged = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const mode = pick ? answerMode(settings.answerStyle, pick.item.direction) : "reveal";

  const advance = useCallback(() => {
    setPick(engine.next(new Date()));
    setAnswered(false);
    setTyped("");
    setCheck(null);
    setIntervals(null);
  }, [engine]);

  // Time each answer from when the question appears
  useEffect(() => {
    questionStart.current = performance.now();
  }, [pick]);

  const finishQuestion = useCallback(
    (result: AnswerCheck | null) => {
      if (!pick) return;
      responseMs.current = performance.now() - questionStart.current;
      setCheck(result);
      setIntervals(previewIntervals(pick.item.memory, new Date()));
      setAnswered(true);
    },
    [pick]
  );

  const submitTyped = useCallback(() => {
    if (!pick || answered) return;
    const elapsed = performance.now() - questionStart.current;
    finishQuestion(checkAnswer(typed, answerFor(pick.item.card, pick.item.direction), elapsed));
    inputRef.current?.blur();
  }, [pick, answered, typed, finishQuestion]);

  const grade = useCallback(
    (value: Grade) => {
      if (!pick || !answered) return;
      const { memory, attempt } = engine.answer(
        pick,
        value,
        { responseMs: Math.round(responseMs.current), typed: mode === "type" ? typed : null },
        new Date()
      );
      onAnswer(attempt, memory);
      advance();
    },
    [pick, answered, engine, mode, typed, onAnswer, advance]
  );

  const pause = useCallback(() => {
    setPaused(true);
    setLastPitStopAt(engine.history.length);
  }, [engine]);

  const resume = useCallback(() => {
    setPaused(false);
    if (settingsChanged.current && !answered) {
      settingsChanged.current = false;
      advance();
    } else {
      questionStart.current = performance.now();
    }
  }, [answered, advance]);

  function changeSettings(next: StudySettings) {
    setSettings(next);
    engine.updateSettings({ directions: next.directions, newCards: next.newCards });
    onSettingsChange(next);
    settingsChanged.current = true;
  }

  async function generate(focus: WeakSpot[]) {
    setGenerating(true);
    setGenerateMessage(null);
    try {
      const res = await fetch("/api/generate-cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deckId: deck.id,
          count: GENERATE_COUNT,
          focus: focus.map((spot) => ({
            front: spot.item.card.front,
            back: spot.item.card.back,
            wrongAnswers: spot.wrongAnswers,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setGenerateMessage({ ok: false, text: data.error || "Could not write cards." });
      } else {
        const cards: StudyCard[] = data.cards.map((card: StudyCard) => ({
          id: card.id,
          front: card.front,
          back: card.back,
          notes: card.notes ?? null,
        }));
        engine.addCards(cards, true);
        setVersion((v) => v + 1);
        setGenerateMessage({
          ok: true,
          text:
            settings.newCards === "off"
              ? `Added ${cards.length} cards. Turn new cards back on to start them.`
              : `Added ${cards.length} cards. They're first in line for new cards.`,
        });
        if (!pick) advance();
      }
    } catch {
      setGenerateMessage({ ok: false, text: "Error writing cards. Check your API key." });
    }
    setGenerating(false);
  }

  async function askCoach() {
    setCoach({ status: "loading" });
    const stats = engine.stats(new Date());
    try {
      const res = await fetch("/api/reflect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deckId: deck.id,
          weakSpots: engine.weakSpots(12).map((spot) => ({
            prompt: promptFor(spot.item.card, spot.item.direction),
            answer: answerFor(spot.item.card, spot.item.direction),
            direction: directionLabel(deck, spot.item.direction),
            misses: spot.misses,
            attempts: spot.attempts,
            wrongAnswers: spot.wrongAnswers,
          })),
          confusions: engine.confusions.slice(-10).map((c) => ({
            direction: directionLabel(deck, c.direction),
            prompt: promptFor(c.card, c.direction),
            expected: answerFor(c.card, c.direction),
            typed: c.typed,
            typedBelongsTo: promptFor(c.other, c.direction),
          })),
          directions: (["forward", "reverse"] as const)
            .map((direction) => ({
              direction: directionLabel(deck, direction),
              ...stats.byDirection[direction],
            }))
            .filter((d) => d.total > 0),
        }),
      });
      const data = await res.json();
      setCoach(
        res.ok
          ? { status: "done", result: data }
          : { status: "error", message: data.error || "Couldn't get coaching." }
      );
    } catch {
      setCoach({ status: "error", message: "Error getting coaching. Check your API key." });
    }
  }

  // Keyboard: Space/Enter reveal or accept, 1-4 grade, P or Esc for a pit stop
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement;
      const inField =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement;
      const onButton = target instanceof HTMLButtonElement;

      if (e.key === "Escape") {
        e.preventDefault();
        if (paused) resume();
        else pause();
        return;
      }
      if (inField) return;

      if (paused) {
        if (e.key === "p" || (e.key === "Enter" && !onButton)) resume();
        return;
      }
      if (e.key === "p") {
        pause();
        return;
      }
      if (!pick) return;

      if (!answered) {
        if (mode === "reveal" && (e.key === " " || e.key === "Enter")) {
          e.preventDefault();
          finishQuestion(null);
        }
        return;
      }
      if (["1", "2", "3", "4"].includes(e.key)) {
        grade(Number(e.key) as Grade);
      } else if ((e.key === "Enter" || e.key === " ") && !onButton) {
        e.preventDefault();
        grade(check?.suggestedGrade ?? 3);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [paused, pick, answered, mode, check, pause, resume, grade, finishQuestion]);

  const now = new Date();
  const stats = engine.stats(now);
  const challenge = engine.challenge();
  const weakSpots = engine.weakSpots();
  const sessionWeakCount = weakSpots.filter((spot) => spot.source === "session").length;

  if (paused) {
    return (
      <PitStop
        deck={deck}
        stats={stats}
        challenge={challenge}
        weakerDirection={engine.weakerDirection()}
        inFlight={engine.inFlight}
        weakSpots={weakSpots}
        confusions={engine.confusions}
        settings={settings}
        coach={coach}
        generating={generating}
        generateMessage={generateMessage}
        generateCount={GENERATE_COUNT}
        onResume={resume}
        onSettingsChange={changeSettings}
        onAskCoach={askCoach}
        onGenerate={generate}
        onSaveToNotebook={onSaveToNotebook}
      />
    );
  }

  if (!pick) {
    return (
      <div className="max-w-xl mx-auto py-10 text-center">
        <h1 className="text-2xl font-bold mb-2">No cards yet</h1>
        <p className="text-gray-500">Add some cards to start studying this deck.</p>
        <div className="mt-6 flex items-center justify-center gap-4">
          <button
            onClick={() => generate([])}
            disabled={generating}
            className="bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700 transition disabled:opacity-50"
          >
            {generating ? "Writing cards..." : `Have Claude write ${GENERATE_COUNT}`}
          </button>
          <Link href={`/deck/${deck.id}?add=1`} className="text-sm text-blue-600 hover:underline">
            Add your own
          </Link>
        </div>
        {generateMessage && !generateMessage.ok && (
          <p className="mt-4 bg-red-50 text-red-600 p-3 rounded-lg text-sm">
            {generateMessage.text}
          </p>
        )}
      </div>
    );
  }

  const { card, direction } = pick.item;
  const reason = reasonLabel(pick);
  const expected = answerFor(card, direction);
  const suggested = check?.suggestedGrade ?? 3;
  const showNudge =
    sessionWeakCount >= NUDGE_WEAK_SPOTS && stats.answered - lastPitStopAt >= NUDGE_MIN_ANSWERS;
  const outOfNew = stats.unseenCards === 0 && settings.newCards === "auto";

  return (
    <div className="max-w-xl mx-auto">
      <div className="flex items-start justify-between gap-4 mb-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-gray-700 truncate">{deck.name}</h1>
          <p className="text-sm text-gray-400 tabular-nums">
            {stats.answered} answered · {stats.due} due · {stats.unseenCards} new left
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span
            title={CHALLENGE[challenge.level].description}
            className={`text-xs font-medium px-2 py-1 rounded-full ${CHALLENGE[challenge.level].className}`}
          >
            {CHALLENGE[challenge.level].label}
            {stats.tested > 0 && ` · ${percent(challenge.accuracy)}`}
          </span>
          <button
            onClick={pause}
            className="relative px-3 py-1.5 rounded-lg text-sm font-medium bg-gray-100 text-gray-700 hover:bg-gray-200 transition"
            title="Pause and look at what isn't sticking (P)"
          >
            Pit stop
            {sessionWeakCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 rounded-full bg-rose-500 text-white text-xs leading-5 text-center tabular-nums">
                {sessionWeakCount}
              </span>
            )}
          </button>
        </div>
      </div>

      <ResultStrip recent={stats.recent} />

      {syncError && (
        <div className="mt-3 bg-red-50 text-red-600 p-3 rounded-lg text-sm">{syncError}</div>
      )}
      {showNudge && (
        <button
          onClick={pause}
          className="mt-3 w-full text-left bg-amber-50 text-amber-900 p-3 rounded-lg text-sm hover:bg-amber-100 transition"
        >
          {sessionWeakCount} cards aren&apos;t sticking. Take a pit stop to look at them →
        </button>
      )}
      {outOfNew && !showNudge && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 bg-gray-50 p-3 rounded-lg text-sm text-gray-600">
          <span>You&apos;ve met every card in this deck.</span>
          <button
            onClick={() => generate(weakSpots)}
            disabled={generating}
            className="text-blue-600 font-medium hover:underline disabled:opacity-50"
          >
            {generating
              ? "Writing cards..."
              : weakSpots.length
                ? `Write ${GENERATE_COUNT} more around your weak spots`
                : `Write ${GENERATE_COUNT} more`}
          </button>
        </div>
      )}
      {generateMessage && (
        <p
          className={`mt-3 p-3 rounded-lg text-sm ${
            generateMessage.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-600"
          }`}
        >
          {generateMessage.text}
        </p>
      )}

      <div
        key={`${pick.item.key}:${stats.answered}`}
        className={`mt-3 bg-white border border-gray-200 rounded-2xl p-6 sm:p-8 ${
          !answered && mode === "reveal" ? "cursor-pointer" : ""
        }`}
        onClick={() => !answered && mode === "reveal" && finishQuestion(null)}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className={`font-medium px-2 py-0.5 rounded-full ${reason.className}`}>
              {reason.label}
            </span>
            {reason.detail && <span className="text-gray-400 truncate">{reason.detail}</span>}
          </div>
          <span className="text-gray-400">{directionLabel(deck, direction)}</span>
        </div>

        <p className="text-2xl font-medium text-center mt-8 mb-6 break-words">
          {promptFor(card, direction)}
        </p>

        {mode === "type" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitTyped();
            }}
          >
            <input
              ref={inputRef}
              autoFocus
              value={typed}
              readOnly={answered}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={`Type the ${answerLanguage(deck, direction)}`}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className={`w-full px-4 py-3 border rounded-xl text-lg text-center focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                !answered
                  ? "border-gray-300"
                  : check?.verdict === "correct"
                    ? "border-green-400 bg-green-50"
                    : check?.verdict === "close"
                      ? "border-amber-400 bg-amber-50"
                      : "border-red-300 bg-red-50"
              }`}
            />
            {!answered && (
              <p className="text-xs text-gray-400 text-center mt-2">
                Enter to check · Enter on an empty box to see the answer · Esc for a pit stop
              </p>
            )}
          </form>
        )}

        {mode === "reveal" && !answered && (
          <p className="text-sm text-gray-400 text-center">Tap to reveal · Space</p>
        )}

        {answered && (
          <div className="text-center">
            {mode === "type" && check && (
              <p
                className={`text-sm font-medium mt-4 ${
                  check.verdict === "correct"
                    ? "text-green-700"
                    : check.verdict === "close"
                      ? "text-amber-700"
                      : "text-red-600"
                }`}
              >
                {check.verdict === "correct"
                  ? "✓ Correct"
                  : check.verdict === "close"
                    ? `≈ ${CLOSE_REASONS[check.reason!]}`
                    : typed.trim()
                      ? "✗ Not quite"
                      : "Here's the answer"}
              </p>
            )}
            <hr className="w-16 mx-auto my-4 border-gray-200" />
            <p className="text-xl text-gray-700 break-words">{expected}</p>
            {card.notes && <p className="text-sm text-gray-500 mt-2">{card.notes}</p>}
          </div>
        )}
      </div>

      {answered && intervals && (
        <>
          <div className="grid grid-cols-4 gap-2 mt-4">
            {GRADES.map(({ grade: value, label, className }) => (
              <button
                key={value}
                onClick={() => grade(value)}
                className={`${className} text-white py-2.5 rounded-xl font-medium text-sm hover:opacity-90 transition ${
                  value === suggested ? "ring-2 ring-offset-2 ring-gray-800" : ""
                }`}
              >
                {label}
                <span className="block text-xs font-normal opacity-80">
                  {value} · {formatInterval(intervals[value])}
                </span>
              </button>
            ))}
          </div>
          <p className="text-xs text-gray-400 text-center mt-2">
            Enter for {GRADES[suggested - 1].label.toLowerCase()} · 1–4 to choose
          </p>
          <div className="flex flex-wrap items-start gap-4 mt-4">
            <NotebookButton key={pick.item.key} onSave={() => onSaveToNotebook(card)} />
            <div className="flex-1 min-w-[12rem]">
              <GrammarHelp
                key={pick.item.key}
                front={card.front}
                back={card.back}
                sourceLanguage={deck.source_language}
                targetLanguage={deck.target_language}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** The last 30 tested answers: filled dots for right, rings for missed. */
function ResultStrip({ recent }: { recent: boolean[] }) {
  if (recent.length === 0) return <div className="h-2.5" />;
  const right = recent.filter(Boolean).length;
  return (
    <div
      className="flex items-center gap-1 h-2.5"
      role="img"
      aria-label={`Last ${recent.length} answers: ${right} right, ${recent.length - right} missed`}
    >
      {recent.map((correct, i) =>
        correct ? (
          <span key={i} className="h-2 w-2 rounded-full bg-green-500" />
        ) : (
          <span key={i} className="h-2.5 w-2.5 rounded-full border-2 border-red-500" />
        )
      )}
    </div>
  );
}
