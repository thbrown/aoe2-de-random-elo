# Age of Empires 2:DE - Random Rating Match Retriever

Playing Guess the elo? Selecting a "random" game from the ongoing matches wont get you a very even distribution of ratings for a variety of reasons. One big one is that player base is roughly normally distributed around the a mean of 1000 (https://ratings.aoe2.se/), so we might expect to have a greater chance of selecting a game with an avg elo of 1000 than selecting a game with an avg elo of 1600 or 400.

This tool attempts to solve this issue by first selecting a random game with an avg rating between two values (500 and 2000 by default). Then it selects the closest ongoing game to that rating. You can select multiple games in the manner with a single query. You can also see the players and civs before clicking spectate, just in case you want to skip over specific civ matchup or you recognize the players.

Live: https://thbrown.github.io/aoe2-de-random-elo/

## Dev Stuff

The page gets live games from a Cloud Function (`functions/live-matches`, see `PLAN.md` for how it works). Set the URL it uses with `VITE_LIVE_MATCHES_URL` (e.g. in `.env.local`), or edit the default in `src/App.jsx`.

### `npm ci`

Installs the exact pinned dependencies (`.npmrc` disables install scripts).

### `npm run dev`

Runs the app in development mode at [http://localhost:5173](http://localhost:5173).

### `npm run build`

Builds the site into `docs/`, which is where GitHub Pages expects it. Commit the result to publish.
