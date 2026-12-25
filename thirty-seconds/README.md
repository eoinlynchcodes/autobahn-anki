# 30 Seconds

The party game, played on everyone's own phone. One person starts a game, the
others join with the 4-letter code, link or QR code. No accounts.

Each turn one player gets five words and 30 seconds to describe them to their
team. Points are the words guessed minus a dice roll of 0 to 2. First team to
the target wins.

- `public/`: the page. The server's clock sets the timer, so all phones agree.
- `api/room.js`: the only endpoint. Phones poll it about once a second.
- `lib/game.js`: the rules. `lib/words.js`: the words.

Games are kept in Vercel's Runtime Cache for 24 hours, so there is no database
to set up. The cache is per region, which is why `vercel.json` pins one.

```bash
npm install && npm run dev   # http://localhost:3030
```

Tests run with the main app's: `npm test` in the repository root. On Vercel this
is its own project with the root directory set to `thirty-seconds`.
