// Run the function once locally: STEAM_ACCOUNT_NAME=... STEAM_PASSWORD=... node local.js
const { liveMatches } = require("./index.js");
const res = {
  headers: {}, set(k, v) { this.headers[k] = v; return this; },
  status(c) { this.code = c; return this; },
  send(b) { console.log(this.code, b); process.exit(); },
  json(b) { console.log(this.code, JSON.stringify(b, null, 1).slice(0, 2500)); process.exit(); },
};
liveMatches({ method: "GET", headers: {} }, res);
