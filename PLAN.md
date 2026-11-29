# Plan: Revive live-match spectating

## Problem
The aoe2.net API is gone (sunset), so the app can't fetch live ranked 1v1 matches or link to `aoe2.net/s/<id>`.

## Findings
- Public World's Edge endpoints don't help: `getRecentMatchHistory` returns finished matches only; `findAdvertisements` returns open lobbies only (automatch games barely appear).
- Candidate source: `findObservableAdvertisements` (powers the in-game Spectate browser). Needs a Relic `sessionID`.
  - **Unverified**: response fields (players, civs, ratings, match id), whether it works now, and the spectate deep-link format (maybe `aoe2de://1/<matchid>`).
- A Relic `sessionID` comes from the game-client flow, not Steam web OpenID:
  1. Log into Steam's client network (username/password; the Python lib has no 2FA support).
  2. Get an encrypted app ticket: `get_encrypted_app_ticket(813780, userdata=b"RLINK")`.
  3. POST the base64 ticket to `https://aoe-api.worldsedgelink.com/game/login/platformlogin` (fields in `../librematch-steam_auth/poc_steam_proxy/__init__.py`, ~line 137). The `sessionID` is `response[1]`.
  4. Call the endpoint with `sessionID` and `connect_id` set to it, plus `callNum=0`, `lastCallTime=33072262`.
- Per-visitor Steam login is not possible: OpenID gives no app ticket, and it would require collecting visitors' Steam credentials. It is also unnecessary, since the spectate list is not user-specific. Use one shared burner account.

## Architecture (no always-on server)
Lazy refresh in the existing GCP Cloud Function (traffic is ~1 user/month, so no polling):
1. Page calls the function.
2. Function reads the cache (Cloud Storage or Firestore; instances are ephemeral).
3. Fresh (< ~60s): return it.
4. Stale: reuse the cached `sessionID` if still valid; otherwise do the Steam login + app ticket + `platformlogin`, then cache the new `sessionID`. Fetch `findObservableAdvertisements`, cache and return it.
- Lock in the cache doc to avoid concurrent logins.
- On refresh failure, return the last cached result, or a clear error.
- Steam username/password in GCP Secret Manager, exposed as env vars.
- Prefer Node (`steam-user`) over the Python lib (`gevent` is awkward in functions). `platformlogin` is a plain HTTP POST.

## Risks
- **Steam Guard**: login from a new datacenter IP may require an email/mobile code. No-guard accounts are restricted. Test early.
- Steam login throttling (mitigated by caching the session).
- Spoofed client against Relic may violate terms; the burner account could be banned. Use an account you don't mind losing; never use a main account.
- Unknown `sessionID` lifetime (the reference proxy refreshes every 3 min).
- Slow first request after a stale cache (~5-15s).

## VERIFIED (2026-11-28, tools/relic-probe/probe.js)
Full chain works from Node (`steam-user` only, Steam Guard disabled on the burner): Steam login -> encrypted app ticket (userdata "RLINK") -> POST `/game/login/platformlogin` (`clientLibVersion=190`) -> `sessionID` -> `GET /game/advertisement/findObservableAdvertisements`.
- Required params (LibreMatch wiki, `getting-started/example-lobby-browser`): `appBinaryChecksum=<game BUILD NUMBER>` (not a hash; latest "Update NNNNN" title in `https://store.steampowered.com/feeds/news/app/813780/`, currently 188329), `dataChecksum=0`, `matchType_id=0`, `modName/modDLLFile/modVersion=INVALID`, `modDLLChecksum=0`, `versionFlags=56950784`, `start`, `count`, `sortOrder=1`, `desc=1`, `sessionID`, `connect_id`. The server enforces these exactly; wrong values return 200 with 0 ads.
- Response `[0, [ad...], [profile...]]`. Ad is a positional array: `[0]` match id, `[6]` host profile id, `[7]` state, `[8]` description ("AUTOMATCH"), `[11]` map, `[12]` options (zlib+base64), `[14]` max players, `[15]` slotinfo (zlib+base64), `[16]` matchtype_id, `[17]` members `[[matchId, profileId, statgroupId, ?, raceId, team, ip]]`, `[24]` start time (unix), `[25]` region. `[2][]` profile list has names (`[1]` profile id, `[4]` name).
- slotinfo decodes to `"<n>,[{...}]"`: `profileInfo.id`, `teamID`, `raceID` (civ).
- Ranked RM 1v1 = `matchtype_id == 6` and `maxplayers == 2` (random-map maps). Not yet checked: whether 26/66/86 are other ranked 1v1 variants.
- Ratings are NOT in the ad. Public, no auth: `GET /community/leaderboard/GetPersonalStat?title=age2&profile_ids=[a,b]` -> `statGroups[]` (profile -> statgroup id) and `leaderboardStats[]` (`statgroup_id`, `leaderboard_id`, `rating`). Use `leaderboard_id == 3` (SOLO_RM_RANKED).
- Civ names: `getAvailableLeaderboards?title=age2` -> `races[]` (id -> name, 62 civs incl. Armenians=0 ... Danes=63). `raceID` in slotinfo uses these ids (this replaces the aoe2.net civ table in src/helper.js).
- Spectate: no link in the response. Match id is the join key; deep-link format still unconfirmed.
- Wiki alternative: `wss://data.aoe2lobby.com/ws/` (third party, no Steam account) subscribe `{"action":"subscribe","type":"matches","context":"spectate"}`.
- Supply chain: deps pinned in tools/relic-probe (npm ci --ignore-scripts, overrides for adm-zip 0.6.1 and protobufjs 7.6.6; npm audit clean).

## Status (2026-11-29)
- [x] Burner Steam account; secrets `steam-username` / `steam-pwd` in Secret Manager (project `age-of-empires-307521`).
- [x] Function deployed: 2nd gen, nodejs22, us-central1, 512MiB, 90s, max 2 instances, public.
      URL: https://us-central1-age-of-empires-307521.cloudfunctions.net/live-matches
      Redeploy: `cd functions/live-matches && gcloud functions deploy live-matches --gen2 --region=us-central1 --runtime=nodejs22 --source=. --entry-point=liveMatches --trigger-http --allow-unauthenticated --memory=512MiB --timeout=90s --max-instances=2 --set-secrets=STEAM_ACCOUNT_NAME=steam-username:latest,STEAM_PASSWORD=steam-pwd:latest --project=age-of-empires-307521`
- [x] Page migrated CRA -> Vite (npm, pinned, `--ignore-scripts`), verified against the real function.
- Game updated and the page says "no live matches"? Check Cloud Logging for "Relic returned 0 observable advertisements". The build number comes from the Steam news feed ("Update NNNNN"); a hotfix with no post leaves it stale. Override it: `gcloud functions deploy live-matches ... --update-env-vars BUILD=<number> --project=age-of-empires-307521` (BUILD wins over the feed; remove it with `--remove-env-vars BUILD`). Current build is on the game's launch screen (bottom-left). If that doesn't fix it, `versionFlags` (56950784) / `clientLibVersion` (190) may have changed: see the LibreMatch wiki `getting-started/example-lobby-browser`.
- [ ] Verify `aoe2de://1/<id>` actually opens the spectator in the game (needs a Windows machine with the game).
- [ ] Commit + push (docs/ is already rebuilt with the live URL).
- [x] Civ icons: all API civs now have icons in `public/civs` (from SiegeEngineers/aoe2techtree `img/Civs`).
- [ ] Optional: delete the old `aoe2-net-cors-proxy` function (nodejs12, dead upstream).
