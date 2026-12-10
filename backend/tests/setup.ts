// Test-only environment. Does not affect production.
process.env.DELTA_API_BASE_URL ??= "https://api.india.delta.exchange";
process.env.DELTA_API_KEY ??= "test-key";
process.env.DELTA_API_SECRET ??= "test-secret";
process.env.TRADING_MODE ??= "LIVE";
process.env.MARGIN_MODE ??= "ISOLATED";
process.env.POSITION_SIDE ??= "SHORT";
process.env.EXCLUDED_SYMBOLS ??= "BTCUSD,ETHUSD";
process.env.ADMIN_USERNAME ??= "testadmin";
process.env.ADMIN_PASSWORD ??= "testpassword";
process.env.MAX_MARGIN_FRACTION ??= "0.02";
process.env.MAX_OPEN_POSITIONS ??= "1";
process.env.DEFAULT_LEVERAGE ??= "3";
process.env.MAX_LEVERAGE ??= "5";
process.env.APP_PORT ??= "8080";
process.env.DATABASE_PATH ??= ":memory:";
