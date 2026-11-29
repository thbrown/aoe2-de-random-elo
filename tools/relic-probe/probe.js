// Probe: log into Steam, get an encrypted app ticket for AoE2:DE, exchange it for a
// Relic sessionID, and fetch findObservableAdvertisements. Flow ported from
// librematch-steam_auth (poc_steam_proxy/__init__.py).
// Usage: STEAM_ACCOUNT_NAME=... STEAM_PASSWORD=... node probe.js
const SteamUser = require("steam-user");
const readline = require("readline");
const fs = require("fs");

const APPID = 813780;
const HOST = "https://aoe-api.worldsedgelink.com";

const accountName = process.env.STEAM_ACCOUNT_NAME;
const password = process.env.STEAM_PASSWORD;
if (!accountName || !password) {
  console.error("Set STEAM_ACCOUNT_NAME and STEAM_PASSWORD");
  process.exit(1);
}

const client = new SteamUser({ dataDirectory: null });

client.on("steamGuard", (domain, callback) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question(`Steam Guard code (${domain ? "email " + domain : "mobile"}): `, (code) => {
    rl.close();
    callback(code.trim());
  });
});

client.on("error", (e) => {
  console.error("Steam error:", e.message, "(eresult", e.eresult + ")");
  process.exit(1);
});

client.on("loggedOn", async () => {
  try {
    console.log("Steam login OK");
    const steamId64 = client.steamID.getSteamID64();
    const alias = client.accountInfo?.name || accountName;

    const ticket = await new Promise((resolve, reject) =>
      client.getEncryptedAppTicket(APPID, Buffer.from("RLINK"), (err, t) =>
        err ? reject(err) : resolve(t)
      )
    );
    console.log("Got encrypted app ticket,", ticket.length, "bytes");

    const form = new URLSearchParams({
      accountType: "STEAM",
      activeMatchId: "-1",
      alias,
      appID: String(APPID),
      auth: Buffer.from(ticket).toString("base64"),
      callNum: "0",
      clientLibVersion: "190",
      connect_id: "",
      country: "US",
      installationType: "windows",
      language: "en",
      lastCallTime: "33072262",
      macAddress: "57-4F-4C-4F-4C-4F",
      majorVersion: "4.0.0",
      minorVersion: "0",
      platformUserID: steamId64,
      startGameToken: "",
      syncHash: "[3705476802, 2905248376]",
      timeoutOverride: "0",
      title: "age2",
    });
    const loginRes = await fetch(`${HOST}/game/login/platformlogin`, { method: "POST", body: form });
    const loginText = await loginRes.text();
    const login = JSON.parse(loginText);
    if (!loginText.includes(`/steam/${steamId64}`)) {
      console.error("Relic login failed:", loginText.slice(0, 500));
      process.exit(1);
    }
    const sessionID = login[1];
    console.log("Relic login OK, sessionID obtained (length", sessionID.length + ")");

    // Params per the LibreMatch wiki "example-lobby-browser" (AoE2:DE).
    // appBinaryChecksum is the game BUILD NUMBER (from the Steam news "Update NNNNN" posts).
    let build = process.env.BUILD;
    if (!build) {
      const feed = await (await fetch(`https://store.steampowered.com/feeds/news/app/${APPID}/`)).text();
      const nums = [...feed.matchAll(/<title>[^<]*Update\s+(\d+)[^<]*<\/title>/gi)].map((m) => Number(m[1]));
      build = String(Math.max(...nums));
    }
    console.log("Using build number:", build);
    const params = new URLSearchParams({
      appBinaryChecksum: build,
      callNum: "0",
      count: "50",
      dataChecksum: "0",
      desc: "1",
      matchType_id: "0",
      modName: "INVALID",
      modDLLChecksum: "0",
      modDLLFile: "INVALID",
      modVersion: "INVALID",
      start: "0",
      sortOrder: "1",
      versionFlags: "56950784",
      sessionID,
      connect_id: sessionID,
    });
    const res = await fetch(`${HOST}/game/advertisement/findObservableAdvertisements?${params}`);
    const body = await res.text();
    console.log("findObservableAdvertisements: HTTP", res.status, body.length, "bytes");
    fs.writeFileSync("observable.json", body);
    try {
      const j = JSON.parse(body);
      console.log("resultCode:", j[0], "| advertisements:", Array.isArray(j[1]) ? j[1].length : "?");
      if (Array.isArray(j[1]) && j[1][0]) console.log("first advertisement (raw):", JSON.stringify(j[1][0]).slice(0, 1200));
    } catch {
      console.log(body.slice(0, 400));
    }
  } catch (e) {
    console.error("Failed:", e);
    process.exitCode = 1;
  } finally {
    client.logOff();
    setTimeout(() => process.exit(), 500);
  }
});

client.logOn({ accountName, password, logonID: Math.floor(Math.random() * 1e9) });
