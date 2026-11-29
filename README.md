# Age of Empires 2:DE - Random Rating Match Retriever

Playing Guess the Elo? Selecting a "random" game from the ongoing matches won't give you an even distribution of ratings, for a variety of reasons. One big one is that the player base is roughly normally distributed around a mean of 1000 (https://ratings.aoe2.se/), so you are far more likely to land on a game with an average rating near 1000 than on one near 400 or 1600.

This tool tries to fix that by choosing the *rating* first, and only then choosing a game. For each game you ask for, it does the following:

1. Picks a random target rating between a minimum and a maximum (500 and 2000 by default). Every rating in that range is equally likely.
2. Looks at all the ongoing ranked 1v1 random map games and finds the one whose average rating (the mean of the two players' ratings) is closest to the target. If only one player has a rating, that player's rating is used.
3. Skips games that were already picked for an earlier target, so you won't see the same game twice in one query.

You can request several games in a single query. Because a game is only chosen from what is live right now, it may not be exactly on target. If few games are live near the target rating, you get the nearest one available. You can see the players and civs before clicking spectate, just in case you want to skip a particular civ matchup or you recognize the players.

Live: https://thbrown.github.io/aoe2-de-random-elo/

## Dev Stuff

The page gets live games from a Cloud Function (`functions/live-matches`, see `PLAN.md` for how it works). Set the URL it uses with `VITE_LIVE_MATCHES_URL` (e.g. in `.env.local`), or edit the default in `src/App.jsx`.

### `npm ci`

Installs the exact pinned dependencies (`.npmrc` disables install scripts).

### `npm run dev`

Runs the app in development mode at [http://localhost:5173](http://localhost:5173).

### `npm run build`

Builds the site into `docs/`, which is where GitHub Pages expects it. Commit the result to publish.
