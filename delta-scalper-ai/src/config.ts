import "dotenv/config";
import { z } from "zod";

const Schema = z.object({
  DELTA_API_BASE_URL: z.string().url().default("https://api.india.delta.exchange"),
  DELTA_API_KEY: z.string().default(""),
  DELTA_API_SECRET: z.string().default(""),
  DELTA_ACCOUNT_LABEL: z.string().min(1).default("delta-scalper-subaccount"),
  TRADING_MODE: z.enum(["SHADOW", "LIVE"]).default("SHADOW"),
  LIVE_ORDERS_ENABLED: z.string().default("false").transform(v => v === "true"),
  MARGIN_MODE: z.literal("ISOLATED").default("ISOLATED"),
  MAX_OPEN_POSITIONS: z.coerce.number().int().min(1).max(1).default(1),
  MAX_RISK_PER_TRADE_FRACTION: z.coerce.number().min(0.0001).max(0.01).default(0.01),
  MAX_MARGIN_FRACTION: z.coerce.number().min(0.001).max(0.05).default(0.05),
  DEFAULT_LEVERAGE: z.coerce.number().int().min(1).max(5).default(3),
  MAX_LEVERAGE: z.coerce.number().int().min(1).max(5).default(5),
  EXCLUDED_SYMBOLS: z.string().default("BTCUSD,ETHUSD").transform(v => v.split(",").map(x => x.trim().toUpperCase()).filter(Boolean)),
  SCAN_INTERVAL_MS: z.coerce.number().int().min(5000).default(15000),
  MARKET_DATA_STALE_SECONDS: z.coerce.number().int().min(5).default(20),
  APP_PORT: z.coerce.number().int().min(1).max(65535).default(8092),
  DATABASE_PATH: z.string().default("./data/delta-scalper-ai.db"),
  LOG_LEVEL: z.enum(["debug","info","warn","error"]).default("info")
});
export const config = Schema.parse(process.env);
if (config.TRADING_MODE === "LIVE" || config.LIVE_ORDERS_ENABLED) {
  throw new Error("LIVE_ORDER_EXECUTION_NOT_AVAILABLE: keep TRADING_MODE=SHADOW and LIVE_ORDERS_ENABLED=false until separately reviewed and approved.");
}
if (config.DEFAULT_LEVERAGE > config.MAX_LEVERAGE) throw new Error("DEFAULT_LEVERAGE exceeds MAX_LEVERAGE");
if (!!config.DELTA_API_KEY !== !!config.DELTA_API_SECRET) throw new Error("Both Delta API credentials must be supplied together");
