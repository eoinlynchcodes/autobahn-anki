"use client";

import Link from "next/link";
import {
  type Challenge,
  type Confusion,
  type Direction,
  type SessionStats,
  type WeakSpot,
  TARGET_ACCURACY,
  answerFor,
  promptFor,
} from "@/lib/study-engine";
import GrammarHelp from "./grammar-help";
import NotebookButton from "./notebook-button";
import { CHALLENGE, type DeckLanguages, directionLabel, percent } from "./labels";
import type { AnswerStyle, StudySettings } from "./settings";

export interface CoachResult {
  summary: string;
  patterns: string[];
  tips: { prompt: string; tip: string }[];
  next_step: string;
}

export type CoachState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "done"; result: CoachResult };

interface Props {
  deck: DeckLanguages & { id: string; name: string };
  stats: SessionStats;
  challenge: Challenge;
  weakerDirection: Direction | null;
  inFlight: number;
  weakSpots: WeakSpot[];
  confusions: Confusion[];
  settings: StudySettings;
  coach: CoachState;
  generating: boolean;
  generateMessage: { ok: boolean; text: string } | null;
  generateCount: number;
  onResume: () => void;
  onSettingsChange: (settings: StudySettings) => void;
  onAskCoach: () => void;
  onGenerate: (focus: WeakSpot[]) => void;
  onSaveToNotebook: (card: WeakSpot["item"]["card"]) => Promise<boolean>;
}

export default function PitStop({
  deck,
  stats,
  challenge,
  weakerDirection,
  inFlight,
  weakSpots,
  confusions,
  settings,
  coach,
  generating,
  generateMessage,
  generateCount,
  onResume,
  onSettingsChange,
  onAskCoach,
  onGenerate,
  onSaveToNotebook,
}: Props) {
  const tips = new Map(
    coach.status === "done" ? coach.result.tips.map((t) => [t.prompt.trim(), t.tip]) : []
  );
  const sessionSpots = weakSpots.filter((spot) => spot.source === "session");
  const historySpots = weakSpots.filter((spot) => spot.source === "history");
  const directions = (["forward", "reverse"] as const).filter(
    (d) => settings.directions === "both" || settings.directions === d
  );

  return (
    <div className="max-w-3xl mx-auto">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold">Pit stop</h1>
          <p className="text-gray-500 mt-1">
            See what isn&apos;t sticking, fix it, then get back to it.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href="/dashboard"
            className="text-sm text-gray-500 hover:text-gray-700 transition"
          >
            End session
          </Link>
          <button
            onClick={onResume}
            autoFocus
            className="bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700 transition"
          >
            Back to it
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <StatTile label="Answered" value={String(stats.answered)} />
        <StatTile
          label="Accuracy"
          value={stats.accuracy === null ? "–" : percent(stats.accuracy)}
          note={`Aim for about ${percent(TARGET_ACCURACY)}`}
        />
        <StatTile
          label="New cards met"
          value={String(stats.introduced)}
          note={`${stats.unseenCards} still to meet`}
        />
        <StatTile
          label="Solid"
          value={`${stats.solid}`}
          note={`of ${stats.totalItems} card directions known for 3+ weeks`}
        />
      </div>

      <div className="grid md:grid-cols-2 gap-3 mt-3">
        <section className="bg-white border border-gray-200 rounded-xl p-5">
          <h2 className="font-semibold">Each direction</h2>
          <div className="mt-4 space-y-4">
            {directions.map((direction) => {
              const record = stats.byDirection[direction];
              const share = record.total ? record.correct / record.total : 0;
              return (
                <div key={direction}>
                  <div className="flex items-baseline justify-between text-sm">
                    <span className="text-gray-700">{directionLabel(deck, direction)}</span>
                    <span className="text-gray-500 tabular-nums">
                      {record.total
                        ? `${record.correct} of ${record.total} · ${percent(share)}`
                        : "Not tested yet"}
                    </span>
                  </div>
                  <div
                    className="mt-1.5 h-2 rounded-full bg-blue-100 overflow-hidden"
                    role="meter"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(share * 100)}
                    aria-label={`${directionLabel(deck, direction)} accuracy`}
                  >
                    <div
                      className="h-full rounded-full bg-blue-600"
                      style={{ width: `${share * 100}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
          <p className="text-sm text-gray-500 mt-4">
            {weakerDirection
              ? `${directionLabel(deck, weakerDirection)} is your weaker side, so it's getting extra turns.`
              : settings.directions !== "both"
                ? "You're studying one direction only. Switch to both below to compare."
                : stats.byDirection.forward.total < 5 || stats.byDirection.reverse.total < 5
                  ? "Answer a few more each way to compare them."
                  : "Both directions are about even."}
          </p>
        </section>

        <section className="bg-white border border-gray-200 rounded-xl p-5">
          <h2 className="font-semibold">Pace</h2>
          <div className="mt-3">
            <span
              className={`inline-block text-xs font-medium px-2 py-0.5 rounded-full ${CHALLENGE[challenge.level].className}`}
            >
              {CHALLENGE[challenge.level].label}
            </span>
          </div>
          <p className="text-sm text-gray-600 mt-2">
            {settings.newCards === "off"
              ? "New cards are paused, so this is all review."
              : CHALLENGE[challenge.level].description}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-2 text-sm">
            <dt className="text-gray-500">Being re-tested</dt>
            <dd className="text-right tabular-nums">{inFlight}</dd>
            <dt className="text-gray-500">Due now</dt>
            <dd className="text-right tabular-nums">{stats.due}</dd>
            <dt className="text-gray-500">Right in a row</dt>
            <dd className="text-right tabular-nums">{stats.streak}</dd>
          </dl>
        </section>
      </div>

      <section className="bg-white border border-gray-200 rounded-xl p-5 mt-3">
        <h2 className="font-semibold">Not sticking</h2>
        {weakSpots.length === 0 ? (
          <p className="text-sm text-gray-500 mt-2">
            Nothing&apos;s slipping yet. Cards you miss more than once will show up here.
          </p>
        ) : (
          <>
            <WeakSpotList
              spots={sessionSpots}
              tips={tips}
              deck={deck}
              onSaveToNotebook={onSaveToNotebook}
            />
            {historySpots.length > 0 && (
              <>
                <h3 className="text-sm font-medium text-gray-500 mt-5">
                  Trouble over time
                </h3>
                <WeakSpotList
                  spots={historySpots}
                  tips={tips}
                  deck={deck}
                  onSaveToNotebook={onSaveToNotebook}
                />
              </>
            )}
          </>
        )}

        {confusions.length > 0 && (
          <>
            <h3 className="text-sm font-medium text-gray-500 mt-5">Mix-ups</h3>
            <ul className="mt-2 space-y-1.5 text-sm">
              {confusions.slice(-8).map((c, i) => (
                <li key={i} className="text-gray-700">
                  Asked “{promptFor(c.card, c.direction)}”, you said “{c.typed}”. That&apos;s
                  the answer to “{promptFor(c.other, c.direction)}”.
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {(weakSpots.length > 0 || confusions.length > 0) && (
        <div className="grid md:grid-cols-2 gap-3 mt-3">
          <section className="bg-white border border-gray-200 rounded-xl p-5">
            <h2 className="font-semibold">Why aren&apos;t these sticking?</h2>
            {coach.status === "done" ? (
              <div className="mt-2 text-sm text-gray-700 space-y-3">
                <p>{coach.result.summary}</p>
                {coach.result.patterns.length > 0 && (
                  <ul className="list-disc pl-5 space-y-1">
                    {coach.result.patterns.map((pattern, i) => (
                      <li key={i}>{pattern}</li>
                    ))}
                  </ul>
                )}
                <p className="font-medium">{coach.result.next_step}</p>
                <p className="text-xs text-gray-400">Tips for each card are in the list above.</p>
              </div>
            ) : (
              <>
                <p className="text-sm text-gray-500 mt-1">
                  Claude looks for what your misses have in common and gives you a
                  memory hook for each card.
                </p>
                <button
                  onClick={onAskCoach}
                  disabled={coach.status === "loading"}
                  className="mt-4 bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700 transition disabled:opacity-50"
                >
                  {coach.status === "loading" ? "Looking..." : "Ask Claude"}
                </button>
                {coach.status === "error" && (
                  <p className="mt-3 bg-red-50 text-red-600 p-3 rounded-lg text-sm">
                    {coach.message}
                  </p>
                )}
              </>
            )}
          </section>

          <section className="bg-white border border-gray-200 rounded-xl p-5">
            <h2 className="font-semibold">Attack the weak spots</h2>
            <p className="text-sm text-gray-500 mt-1">
              Claude writes {generateCount} new cards built around these: example
              sentences, related forms, and the words you mix them up with.
            </p>
            <button
              onClick={() => onGenerate(weakSpots)}
              disabled={generating}
              className="mt-4 bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700 transition disabled:opacity-50"
            >
              {generating ? "Writing cards..." : `Write ${generateCount} cards`}
            </button>
            {generateMessage && (
              <p
                className={`mt-3 p-3 rounded-lg text-sm ${
                  generateMessage.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-600"
                }`}
              >
                {generateMessage.text}
              </p>
            )}
          </section>
        </div>
      )}

      <section className="bg-white border border-gray-200 rounded-xl p-5 mt-3">
        <h2 className="font-semibold">Settings</h2>
        <div className="mt-4 space-y-4">
          <Choice
            label="Directions"
            value={settings.directions}
            options={[
              { value: "both", label: "Both, mixed" },
              { value: "forward", label: `${directionLabel(deck, "forward")} only` },
              { value: "reverse", label: `${directionLabel(deck, "reverse")} only` },
            ]}
            onChange={(directions) => onSettingsChange({ ...settings, directions })}
          />
          <Choice<AnswerStyle>
            label="Answer by"
            value={settings.answerStyle}
            options={[
              { value: "auto", label: "Typing when I produce, flipping when I recognise" },
              { value: "type", label: "Always typing" },
              { value: "reveal", label: "Always flipping" },
            ]}
            onChange={(answerStyle) => onSettingsChange({ ...settings, answerStyle })}
          />
          <Choice
            label="New cards"
            value={settings.newCards}
            options={[
              { value: "auto", label: "Pace them to how I'm doing" },
              { value: "off", label: "Pause new cards" },
            ]}
            onChange={(newCards) => onSettingsChange({ ...settings, newCards })}
          />
        </div>
      </section>
    </div>
  );
}

function StatTile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-4">
      <div className="text-sm text-gray-500">{label}</div>
      <div className="text-2xl font-semibold mt-1 tabular-nums">{value}</div>
      {note && <div className="text-xs text-gray-400 mt-1">{note}</div>}
    </div>
  );
}

function WeakSpotList({
  spots,
  tips,
  deck,
  onSaveToNotebook,
}: {
  spots: WeakSpot[];
  tips: Map<string, string>;
  deck: DeckLanguages;
  onSaveToNotebook: Props["onSaveToNotebook"];
}) {
  return (
    <ul className="mt-3 divide-y divide-gray-100">
      {spots.map((spot) => {
        const { card, direction } = spot.item;
        const prompt = promptFor(card, direction);
        const tip = tips.get(prompt.trim());
        return (
          <li key={spot.item.key} className="py-3">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium">{prompt}</span>
              <span className="text-gray-400">→</span>
              <span className="text-gray-700">{answerFor(card, direction)}</span>
              <span className="text-xs text-gray-400">{directionLabel(deck, direction)}</span>
            </div>
            <p className="text-sm text-gray-500 mt-0.5">
              {spot.source === "session"
                ? `Missed ${spot.misses} of ${spot.attempts} this session`
                : `Forgotten ${spot.misses} times over ${spot.attempts} reviews`}
              {spot.wrongAnswers.length > 0 &&
                ` · you said ${spot.wrongAnswers.map((a) => `“${a}”`).join(", ")}`}
            </p>
            {tip && (
              <p className="text-sm text-blue-900 bg-blue-50 rounded-lg px-3 py-2 mt-2">
                {tip}
              </p>
            )}
            <div className="flex flex-wrap items-start gap-4 mt-2">
              <NotebookButton onSave={() => onSaveToNotebook(card)} />
              <div className="flex-1 min-w-[12rem]">
                <GrammarHelp
                  front={card.front}
                  back={card.back}
                  sourceLanguage={deck.source_language}
                  targetLanguage={deck.target_language}
                />
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset>
      <legend className="text-sm text-gray-500 mb-1.5">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            onClick={() => onChange(option.value)}
            className={`px-3 py-1.5 rounded-lg text-sm border transition ${
              option.value === value
                ? "bg-blue-600 border-blue-600 text-white"
                : "bg-white border-gray-200 text-gray-700 hover:bg-gray-50"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
