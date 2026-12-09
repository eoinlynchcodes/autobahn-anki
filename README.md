# Autobahn Anki

Flashcards for learning a language as fast as possible. Studying is one
continuous, adaptive test: every answer changes what comes next.

## How studying works

Open a deck and start answering. The session never runs out; after each answer
the study engine (`src/lib/study-engine.ts`) picks the most useful card to ask
next:

1. **Re-tests.** A card you miss comes back after 3 more cards, then 8, then 20.
   Cards you keep missing are spaced further apart and flagged for the pit stop
   instead of being drilled endlessly.
2. **Mix-ups.** Type another card's answer and that card is asked right after,
   so you have to tell the two apart.
3. **Both directions.** Every card is learned both ways (say German → English
   *and* English → German), tracked separately. Get a card one way and it's asked the
   other way a few cards later. Whichever direction you're weaker in gets more
   of the reviews.
4. **New cards, paced to you.** The engine aims for about 85% correct. Above
   that it adds new cards faster; below it, it stops adding and consolidates.
5. **Fading cards.** A memory model (`src/lib/memory-model.ts`, based on FSRS)
   predicts your chance of recalling each card in each direction right now, and
   reviews the ones closest to being forgotten.
6. **Reviewing ahead** when nothing is due, weakest first.

You type answers when producing the language you're learning and flip cards when
recognising it (changeable). Typed answers are graded automatically: missing
accents, a wrong article, or a small typo count as "almost".

**Pit stop** (P or Esc) pauses to show what isn't sticking: accuracy in each
direction, the cards you keep missing and what you typed instead, and mix-ups.
From there Claude can explain why they aren't sticking, with a memory hook for
each card, or write new cards built around your weak spots. When you've met
every card in a deck, the session offers to write more.

## Setup

1. Create a Supabase project and run `src/lib/supabase/schema.sql` in its SQL
   Editor.
2. Set environment variables:
   - `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `ANTHROPIC_API_KEY` for grammar explanations, card writing and coaching
3. `npm install` and `npm run dev`, then open http://localhost:3000.

### Upgrading an existing database

Databases created before adaptive study need
`src/lib/supabase/migrations/001_adaptive_study.sql`, run once in the Supabase
SQL Editor. It adds the per-direction memory and review log tables and carries
your existing review progress over as the front → back direction. The app tells
you if it hasn't been run.

## Development

```bash
npm test        # unit tests for the memory model, answer checking and study engine
npm run lint
npm run build
```
