import Anthropic from "@anthropic-ai/sdk";
import { jsonSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/json-schema";
import { createClient } from "@/lib/supabase/server";
import { NextRequest, NextResponse } from "next/server";

// Looks at the cards a learner isn't retaining and explains why, with a
// concrete fix for each.

export const maxDuration = 60;

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

const MAX_WEAK_SPOTS = 12;
const MAX_CONFUSIONS = 10;

const coachingFormat = jsonSchemaOutputFormat({
  type: "object",
  properties: {
    summary: { type: "string" },
    patterns: { type: "array", items: { type: "string" } },
    tips: {
      type: "array",
      items: {
        type: "object",
        properties: {
          prompt: { type: "string" },
          tip: { type: "string" },
        },
        required: ["prompt", "tip"],
        additionalProperties: false,
      },
    },
    next_step: { type: "string" },
  },
  required: ["summary", "patterns", "tips", "next_step"],
  additionalProperties: false,
});

interface WeakSpotInput {
  prompt: string;
  answer: string;
  direction: string;
  misses: number;
  attempts: number;
  wrongAnswers: string[];
}

interface ConfusionInput {
  direction: string;
  prompt: string;
  expected: string;
  typed: string;
  typedBelongsTo: string;
}

interface DirectionInput {
  direction: string;
  correct: number;
  total: number;
}

const text = (value: unknown, max = 300) =>
  typeof value === "string" ? value.slice(0, max) : "";
const count = (value: unknown) =>
  Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;

function parseWeakSpots(value: unknown): WeakSpotInput[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_WEAK_SPOTS).map((spot) => ({
    prompt: text(spot?.prompt),
    answer: text(spot?.answer),
    direction: text(spot?.direction, 60),
    misses: count(spot?.misses),
    attempts: count(spot?.attempts),
    wrongAnswers: Array.isArray(spot?.wrongAnswers)
      ? spot.wrongAnswers.slice(0, 5).map((answer: unknown) => text(answer, 100))
      : [],
  }));
}

function parseConfusions(value: unknown): ConfusionInput[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_CONFUSIONS).map((confusion) => ({
    direction: text(confusion?.direction, 60),
    prompt: text(confusion?.prompt),
    expected: text(confusion?.expected),
    typed: text(confusion?.typed, 100),
    typedBelongsTo: text(confusion?.typedBelongsTo),
  }));
}

function parseDirections(value: unknown): DirectionInput[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 2).map((direction) => ({
    direction: text(direction?.direction, 60),
    correct: count(direction?.correct),
    total: count(direction?.total),
  }));
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json();
  const weakSpots = parseWeakSpots(body.weakSpots).filter((spot) => spot.prompt);
  const confusions = parseConfusions(body.confusions).filter((c) => c.prompt);
  const directions = parseDirections(body.directions);

  if (weakSpots.length === 0 && confusions.length === 0) {
    return NextResponse.json(
      { error: "Nothing to look at yet. Keep studying and try again." },
      { status: 400 }
    );
  }

  const { data: deck } = await supabase
    .from("decks")
    .select("name, source_language, target_language")
    .eq("id", body.deckId)
    .single();

  if (!deck) {
    return NextResponse.json({ error: "Deck not found" }, { status: 404 });
  }

  const systemPrompt = `You coach a language learner who studies with adaptive flashcards. They speak ${deck.source_language} and are learning ${deck.target_language}. Each card is tested in both directions: recognising the ${deck.target_language} and producing it.

Your job is to work out why particular cards aren't sticking and give fixes the learner can use on their next attempt. Look for what the misses have in common: false friends, similar-looking words, gender or article errors, irregular forms, a word that only fails in one direction. Each fix should be concrete and memorable: a mnemonic, a contrast with the word they confused it with, a rule, or a tiny example sentence. Skip generic study advice like "review more often".

Write in ${deck.source_language}, quoting ${deck.target_language} where it helps. Keep it short: summary in two or three sentences, at most three patterns, one sentence per tip, one sentence for the next step.`;

  const userPrompt = `Deck: ${deck.name}

${
  directions.length
    ? `Accuracy by direction this session:
${directions.map((d) => `- ${d.direction}: ${d.correct} of ${d.total} right`).join("\n")}

`
    : ""
}Cards that aren't sticking:
<weak_cards>
${
  weakSpots
    .map(
      (spot) =>
        `- [${spot.direction}] asked "${spot.prompt}", answer "${spot.answer}": missed ${spot.misses} of ${spot.attempts}${
          spot.wrongAnswers.length
            ? `; they answered ${spot.wrongAnswers.map((a) => `"${a}"`).join(", ")}`
            : ""
        }`
    )
    .join("\n") || "(none)"
}
</weak_cards>

Mix-ups, where they gave another card's answer:
<mix_ups>
${
  confusions
    .map(
      (c) =>
        `- [${c.direction}] asked "${c.prompt}" (answer "${c.expected}"), they said "${c.typed}", which is the answer to "${c.typedBelongsTo}"`
    )
    .join("\n") || "(none)"
}
</mix_ups>

Give a tip for each card that isn't sticking, with "prompt" copied exactly from what was asked.`;

  try {
    const message = await anthropic.messages.parse({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { effort: "medium", format: coachingFormat },
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    });

    if (message.stop_reason === "refusal" || !message.parsed_output) {
      return NextResponse.json(
        { error: "Claude couldn't look at these cards." },
        { status: 502 }
      );
    }
    return NextResponse.json(message.parsed_output);
  } catch (error) {
    console.error("Claude API error:", error);
    if (error instanceof Anthropic.RateLimitError) {
      return NextResponse.json(
        { error: "Claude is busy right now. Try again in a minute." },
        { status: 429 }
      );
    }
    return NextResponse.json(
      { error: "Couldn't get coaching. Check your API key and try again." },
      { status: 500 }
    );
  }
}
