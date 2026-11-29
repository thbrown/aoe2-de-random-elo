// Cloud Function (HTTP): returns live ranked random-map 1v1 AoE2:DE matches.
// Flow verified in tools/relic-probe: Steam login -> encrypted app ticket ->
// Relic platformlogin -> findObservableAdvertisements; ratings from the public
// GetPersonalStat endpoint. State is in-memory only (cold start = fresh login);
// the Relic session is reused until the API answers 401.
//
// Env: STEAM_ACCOUNT_NAME, STEAM_PASSWORD (from Secret Manager); optional BUILD
// (game build number; overrides the Steam news feed lookup), ALLOWED_ORIGINS (comma separated).
const SteamUser = require("steam-user");
const zlib = require("zlib");

const APPID = 813780;
const HOST = "https://aoe-api.worldsedgelink.com";
const UA = "aoe2-random-elo (+https://github.com/thbrown/aoe2-de-random-elo)";
const MATCH_TTL_MS = 60 * 1000;
const MIN_RELOGIN_GAP_MS = 60 * 1000; // never log in to Steam more often than this
const BUILD_TTL_MS = 60 * 60 * 1000;
const RM_1V1_MATCHTYPE = 6;
const RM_1V1_LEADERBOARD = 3;
const ALLOWED_ORIGINS = (
  process.env.ALLOWED_ORIGINS || "https://thbrown.github.io,http://localhost:3000,http://localhost:5173"
).split(",");

const cache = {
  matches: null, // { at, data }
  session: null, // { at, id }
  build: null, // { at, value }
  races: null, // { id -> name }
  inflight: null,
};

async function getJson(url, init = {}) {
  const res = await fetch(url, { ...init, headers: { "User-Agent": UA, ...(init.headers || {}) } });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} from ${new URL(url).pathname}: ${text.slice(0, 150)}`);
    err.status = res.status;
    throw err;
  }
  return JSON.parse(text);
}

async function getBuild() {
  // A manually set BUILD always wins (use it when the Steam news feed is stale).
  if (process.env.BUILD) return process.env.BUILD;
  if (cache.build && Date.now() - cache.build.at < BUILD_TTL_MS) return cache.build.value;
  try {
    const feed = await (
      await fetch(`https://store.steampowered.com/feeds/news/app/${APPID}/`, { headers: { "User-Agent": UA } })
    ).text();
    const nums = [...feed.matchAll(/<title>[^<]*Update\s+(\d+)[^<]*<\/title>/gi)].map((m) => Number(m[1]));
    if (nums.length) {
      cache.build = { at: Date.now(), value: String(Math.max(...nums)) };
      return cache.build.value;
    }
  } catch (e) {
    console.warn("build lookup failed:", e.message);
  }
  throw new Error("Could not determine game build number (set BUILD)");
}

function steamEncryptedTicket() {
  const accountName = process.env.STEAM_ACCOUNT_NAME;
  const password = process.env.STEAM_PASSWORD;
  if (!accountName || !password) throw new Error("STEAM_ACCOUNT_NAME / STEAM_PASSWORD not set");
  return new Promise((resolve, reject) => {
    const client = new SteamUser({ dataDirectory: null });
    const done = (fn, v) => {
      clearTimeout(timer);
      try { client.logOff(); } catch {}
      fn(v);
    };
    const timer = setTimeout(() => done(reject, new Error("Steam login timed out")), 30000);
    client.on("steamGuard", () => done(reject, new Error("Steam Guard is enabled on the account")));
    client.on("error", (e) => done(reject, new Error(`Steam error: ${e.message}`)));
    client.on("loggedOn", () => {
      const steamId64 = client.steamID.getSteamID64();
      const alias = client.accountInfo?.name || accountName;
      client.getEncryptedAppTicket(APPID, Buffer.from("RLINK"), (err, ticket) =>
        err ? done(reject, err) : done(resolve, { ticket, steamId64, alias })
      );
    });
    client.logOn({ accountName, password, logonID: Math.floor(Math.random() * 1e9) });
  });
}

async function relicLogin() {
  const { ticket, steamId64, alias } = await steamEncryptedTicket();
  const form = new URLSearchParams({
    accountType: "STEAM", activeMatchId: "-1", alias, appID: String(APPID),
    auth: Buffer.from(ticket).toString("base64"), callNum: "0", clientLibVersion: "190",
    connect_id: "", country: "US", installationType: "windows", language: "en",
    lastCallTime: "33072262", macAddress: "57-4F-4C-4F-4C-4F", majorVersion: "4.0.0",
    minorVersion: "0", platformUserID: steamId64, startGameToken: "",
    syncHash: "[3705476802, 2905248376]", timeoutOverride: "0", title: "age2",
  });
  const res = await fetch(`${HOST}/game/login/platformlogin`, { method: "POST", body: form, headers: { "User-Agent": UA } });
  const text = await res.text();
  if (!text.includes(`/steam/${steamId64}`)) throw new Error(`Relic login failed: ${text.slice(0, 150)}`);
  return JSON.parse(text)[1];
}

// The session is reused until Relic rejects it (HTTP 401), then replaced.
async function getSession(forceNew) {
  if (!forceNew && cache.session) return cache.session.id;
  if (cache.session && Date.now() - cache.session.at < MIN_RELOGIN_GAP_MS) {
    throw new Error("Relic session rejected right after login; not retrying yet");
  }
  const id = await relicLogin();
  cache.session = { at: Date.now(), id };
  return id;
}

async function fetchObservable(sessionID, build) {
  const params = new URLSearchParams({
    appBinaryChecksum: build, callNum: "0", count: "200", dataChecksum: "0", desc: "1",
    matchType_id: "0", modName: "INVALID", modDLLChecksum: "0", modDLLFile: "INVALID",
    modVersion: "INVALID", start: "0", sortOrder: "1", versionFlags: "56950784",
    sessionID, connect_id: sessionID,
  });
  const j = await getJson(`${HOST}/game/advertisement/findObservableAdvertisements?${params}`);
  if (!Array.isArray(j) || j[0] !== 0 || !Array.isArray(j[1])) throw new Error("Unexpected observable response");
  return j;
}

async function getRaces() {
  if (cache.races) return cache.races;
  const j = await getJson(`${HOST}/community/leaderboard/getAvailableLeaderboards?title=age2`);
  cache.races = Object.fromEntries(j.races.map((r) => [r.id, r.name]));
  return cache.races;
}

// Ad indexes (positional): 0 match id, 11 map, 14 max players, 16 matchtype,
// 17 members [[matchId, profileId, ?, statgroupId, raceId, team, ip]], 24 start time (unix),
// 25 relay region.
function prettyMap(raw) {
  return String(raw)
    .replace(/\.rms2?$/i, "")
    .replace(/_/g, " ")
    .replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

function parseMatches(resp) {
  const names = new Map((resp[2] || []).map((p) => [p[1], p[4]]));
  return resp[1]
    .filter((a) => a[16] === RM_1V1_MATCHTYPE && a[14] === 2 && Array.isArray(a[17]) && a[17].length === 2)
    .map((a) => ({
      matchId: a[0],
      map: prettyMap(a[11]),
      startTime: typeof a[24] === "number" ? a[24] : null,
      players: a[17].map((m) => ({ profileId: m[1], statGroupId: m[3], raceId: m[4], name: names.get(m[1]) || null })),
    }));
}

async function addRatings(matches) {
  const ids = [...new Set(matches.flatMap((m) => m.players.map((p) => p.profileId)))];
  const ratings = new Map(); // statgroupId -> rating
  for (let i = 0; i < ids.length; i += 50) {
    const url = `${HOST}/community/leaderboard/GetPersonalStat?title=age2&profile_ids=${encodeURIComponent(JSON.stringify(ids.slice(i, i + 50)))}`;
    const j = await getJson(url);
    for (const s of j.leaderboardStats || []) {
      if (s.leaderboard_id === RM_1V1_LEADERBOARD) ratings.set(s.statgroup_id, s.rating);
    }
  }
  const races = await getRaces();
  for (const m of matches) {
    for (const p of m.players) {
      p.rating = ratings.get(p.statGroupId) ?? null;
      p.civ = races[p.raceId] ?? null;
      delete p.statGroupId;
    }
  }
  return matches;
}

async function refresh() {
  const build = await getBuild();
  let resp;
  try {
    resp = await fetchObservable(await getSession(false), build);
  } catch (e) {
    if (e.status !== 401) throw e; // only re-authenticate on auth failures
    console.warn("Relic session rejected (401), logging in again");
    resp = await fetchObservable(await getSession(true), build);
  }
  if (resp[1].length === 0) {
    // Relic answers 200 with an empty list when the build / versionFlags / clientLibVersion are stale.
    console.warn(`Relic returned 0 observable advertisements (build ${build}); check build number, versionFlags and clientLibVersion`);
  }
  const matches = await addRatings(parseMatches(resp));
  return { fetchedAt: Math.floor(Date.now() / 1000), build, matches };
}

async function getMatches() {
  if (cache.matches && Date.now() - cache.matches.at < MATCH_TTL_MS) return { ...cache.matches.data, cached: true };
  if (!cache.inflight) {
    cache.inflight = refresh()
      .then((data) => { cache.matches = { at: Date.now(), data }; return data; })
      .finally(() => { cache.inflight = null; });
  }
  try {
    return { ...(await cache.inflight), cached: false };
  } catch (e) {
    if (cache.matches) return { ...cache.matches.data, cached: true, stale: true, error: e.message };
    throw e;
  }
}

exports.liveMatches = async (req, res) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
  }
  res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "GET") return res.status(405).send("Method not allowed");
  try {
    res.set("Cache-Control", "public, max-age=30");
    res.status(200).json(await getMatches());
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: "Could not fetch live matches" });
  }
};
