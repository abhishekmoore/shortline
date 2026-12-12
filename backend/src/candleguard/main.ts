import "dotenv/config";
import { CandleguardStore } from "./store.js";
import { CandleguardEngine } from "./engine.js";
import { CandleguardClient } from "./client.js";
import { createCandleguardApp } from "./server.js";
import { candleguardConfig } from "./config.js";

const store = new CandleguardStore();
const client = new CandleguardClient();
const engine = new CandleguardEngine(store, client);
const app = createCandleguardApp(engine, store);

app.listen(candleguardConfig.port, () => {
  console.log(`CANDLEGUARD listening on ${candleguardConfig.port}`);
  void engine.boot();
});
