export const candleguardConfig = {
  enabled: process.env.CANDLEGUARD_ENABLED !== "false",
  liveOrders: process.env.CANDLEGUARD_LIVE_ORDERS === "true",
  timeframe: "1m", // BOT 2 is intentionally a single-timeframe strategy.
  // SOLUSD only: environment overrides must never expand the scanner universe.
  
  maxActiveCycles: 1,
  baseUrl: (process.env.CANDLEGUARD_DELTA_BASE_URL || process.env.DELTA_API_BASE_URL || "https://api.india.delta.exchange").replace(/\/$/, ""),
  apiKey: process.env.SHYTOON_SUBACCOUNT_DELTA_KEY || "",
  apiSecret: process.env.SHYTOON_SUBACCOUNT_DELTA_SECRET || "",
  accountId: process.env.SHYTOON_SUBACCOUNT_DELTA_ID || "",
  allowedSymbols: ["SOLUSD"],
  excluded: new Set(["BTCUSD", "ETHUSD"]),
  maxMarginUsd: Number(process.env.CANDLEGUARD_MAX_MARGIN_USD || 25),
  leverage: Number(process.env.CANDLEGUARD_INITIAL_LEVERAGE || 1),
  dailyLossLimitUsd: Number(process.env.CANDLEGUARD_DAILY_LOSS_LIMIT_USD || 2),
  maxCycleLossUsd: Number(process.env.CANDLEGUARD_MAX_CYCLE_LOSS_USD || 0.5),
  port: Number(process.env.CANDLEGUARD_PORT || 8082),
  databasePath: process.env.CANDLEGUARD_DATABASE_PATH || "./data/candleguard.db",
  orderPrefix: "cg-",
};

export function credentialsPresent(): boolean {
  return Boolean(process.env.SHYTOON_SUBACCOUNT_DELTA_KEY && process.env.SHYTOON_SUBACCOUNT_DELTA_SECRET && process.env.SHYTOON_SUBACCOUNT_DELTA_ID);
}
