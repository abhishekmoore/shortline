import { z } from "zod";
import "dotenv/config";

const ConfigSchema = z.object({
  DELTA_API_BASE_URL: z.string().url(),
  DELTA_API_KEY: z.string().min(1),
  DELTA_API_SECRET: z.string().min(1),
  TRADING_MODE: z.literal("LIVE"),
  MARGIN_MODE: z.literal("ISOLATED"),
  POSITION_SIDE: z.literal("SHORT"),
  MAX_MARGIN_FRACTION: z.coerce.number().min(0.001).max(1).default(0.05),
  MAX_RISK_PER_TRADE_FRACTION: z.coerce.number().min(0.0001).max(0.01).default(0.01),
  ESTIMATED_TAKER_FEE_RATE: z.coerce.number().min(0).max(0.01).default(0.0005),
  ESTIMATED_SLIPPAGE_RATE: z.coerce.number().min(0).max(0.02).default(0.0005),
  SCALP_MIN_NET_PROFIT_PCT: z.coerce.number().min(0.0001).max(0.05).default(0.001),
  MAX_OPEN_POSITIONS: z.coerce.number().int().positive().default(1),
  DEFAULT_LEVERAGE: z.coerce.number().int().min(1).max(5).default(3),
  MAX_LEVERAGE: z.coerce.number().int().min(1).max(5).default(5),
  EXCLUDED_SYMBOLS: z.string().transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean)),
  ADMIN_USERNAME: z.string().min(1),
  ADMIN_PASSWORD: z.string().min(8),
  MARKET_DATA_STALE_SECONDS: z.coerce.number().int().positive().default(15),
  WORKER_HEARTBEAT_SECONDS: z.coerce.number().int().positive().default(10),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  APP_PORT: z.coerce.number().int().positive().default(8080),
  DATABASE_PATH: z.string().default("./data/shortline.db"),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

function loadConfig(): AppConfig {
  const parsed = ConfigSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error("Invalid production configuration:", parsed.error.flatten());
    process.exit(1);
  }
  if (parsed.data.DEFAULT_LEVERAGE > parsed.data.MAX_LEVERAGE) {
    console.error("DEFAULT_LEVERAGE cannot exceed MAX_LEVERAGE");
    process.exit(1);
  }
  return parsed.data;
}

export const config = loadConfig();
