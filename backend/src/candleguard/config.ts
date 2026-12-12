export const candleguardConfig = {
  enabled: process.env.CANDLEGUARD_ENABLED !== "false",
  liveOrders: false,
  timeframe: process.env.CANDLEGUARD_TIMEFRAME || "1m",
  maxActiveCycles: 1,
  baseUrl: (process.env.CANDLEGUARD_DELTA_BASE_URL || process.env.DELTA_API_BASE_URL || "https://api.india.delta.exchange").replace(/\/$/, ""),
  apiKey: process.env.SHYTOON_SUBACCOUNT_DELTA_KEY || "",
  apiSecret: process.env.SHYTOON_SUBACCOUNT_DELTA_SECRET || "",
  accountId: process.env.SHYTOON_SUBACCOUNT_DELTA_ID || "",
  allowedSymbols: (process.env.CANDLEGUARD_ALLOWED_SYMBOLS || "SOLUSD,AVAXUSD,SUIUSD,ADAUSD,DOTUSD,LINKUSD,UNIUSD,AAVEUSD,INJUSD,XRPUSD,DOGEUSD,LTCUSD,BCHUSD,ARBUSD,OPUSD,NEARUSD,APTUSD,WIFUSD,1000BONKUSD,1000PEPEUSD").split(",").map((s) => s.trim()).filter(Boolean),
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

export function liveOrdersEnabled(): boolean {
  return process.env.CANDLEGUARD_LIVE_ORDERS === "true";
}

export function liveOrdersFailClosed(): { ok: boolean; reason: string } {
  const value = process.env.CANDLEGUARD_LIVE_ORDERS;
  if (value === undefined || value === "") return { ok: true, reason: "LIVE_ORDERS_MISSING_TREATED_FALSE" };
  if (value === "false") return { ok: true, reason: "LIVE_ORDERS_DISABLED" };
  if (value === "true") return { ok: false, reason: "LIVE_ORDERS_UNEXPECTEDLY_ENABLED" };
  return { ok: false, reason: "LIVE_ORDERS_MALFORMED" };
}
