-- Migration 001: adaptive study
--
-- Adds per-direction card memory and a review log for the adaptive study
-- engine. Run once in the Supabase SQL Editor on a database created from an
-- earlier schema.sql. It's safe to run again.

-- Memory of each card in each direction (see src/lib/memory-model.ts).
-- "forward" is front -> back, "reverse" is back -> front.
create table if not exists public.card_memory (
  card_id uuid references public.cards(id) on delete cascade not null,
  direction text not null check (direction in ('forward', 'reverse')),
  user_id uuid references auth.users(id) on delete cascade not null,
  deck_id uuid references public.decks(id) on delete cascade not null,
  stability real not null, -- days until recall drops to 90%
  difficulty real not null, -- 1 (easy) to 10 (hard)
  reps integer not null default 0,
  lapses integer not null default 0,
  last_review timestamptz not null,
  due timestamptz not null,
  primary key (card_id, direction)
);

-- Every answer, for spotting weak spots and mix-ups over time
create table if not exists public.review_log (
  id uuid default uuid_generate_v4() primary key,
  user_id uuid references auth.users(id) on delete cascade not null,
  deck_id uuid references public.decks(id) on delete cascade not null,
  card_id uuid references public.cards(id) on delete cascade not null,
  direction text not null check (direction in ('forward', 'reverse')),
  grade smallint not null check (grade between 1 and 4), -- again, hard, good, easy
  correct boolean not null,
  reason text not null, -- why the card was asked: new, retest, due, ...
  response_ms integer,
  typed_answer text,
  recall_before real, -- predicted chance of recall when asked
  reviewed_at timestamptz default now() not null
);

alter table public.card_memory enable row level security;
alter table public.review_log enable row level security;

drop policy if exists "Users can view own card memory" on public.card_memory;
drop policy if exists "Users can insert own card memory" on public.card_memory;
drop policy if exists "Users can update own card memory" on public.card_memory;
drop policy if exists "Users can delete own card memory" on public.card_memory;
create policy "Users can view own card memory" on public.card_memory
  for select using (auth.uid() = user_id);
create policy "Users can insert own card memory" on public.card_memory
  for insert with check (auth.uid() = user_id);
create policy "Users can update own card memory" on public.card_memory
  for update using (auth.uid() = user_id);
create policy "Users can delete own card memory" on public.card_memory
  for delete using (auth.uid() = user_id);

drop policy if exists "Users can view own review log" on public.review_log;
drop policy if exists "Users can insert own review log" on public.review_log;
drop policy if exists "Users can delete own review log" on public.review_log;
create policy "Users can view own review log" on public.review_log
  for select using (auth.uid() = user_id);
create policy "Users can insert own review log" on public.review_log
  for insert with check (auth.uid() = user_id);
create policy "Users can delete own review log" on public.review_log
  for delete using (auth.uid() = user_id);

create index if not exists idx_card_memory_deck_due on public.card_memory(deck_id, due);
create index if not exists idx_review_log_deck_time on public.review_log(deck_id, reviewed_at desc);

-- Carry existing progress over. The old schedule only ever tested front -> back,
-- so it becomes the forward direction: its interval becomes stability (both
-- mean "days until a review is due") and its ease becomes difficulty.
insert into public.card_memory
  (card_id, direction, user_id, deck_id, stability, difficulty, reps, lapses, last_review, due)
select
  id,
  'forward',
  user_id,
  deck_id,
  case when repetitions > 0 then greatest(cards."interval", 1) else 0.4 end,
  least(greatest(9 - ((ease_factor - 1.3) / 1.2) * 6, 1), 10),
  greatest(repetitions, 1),
  0,
  last_reviewed,
  next_review
from public.cards
where last_reviewed is not null
on conflict (card_id, direction) do nothing;
