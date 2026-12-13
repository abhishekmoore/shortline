import crypto from "crypto";
import { candleguardConfig } from "./config.js";

export interface DeltaOrderRequest {
  product_symbol: "SOLUSD";
  size: number;
  side: "buy" | "sell";
  order_type: "market_order" | "limit_order";
  limit_price?: string;
  reduce_only?: boolean;
  client_order_id: string;
  time_in_force?: "gtc" | "ioc";
  stop_order_type?: "stop_loss_order" | "take_profit_order";
  stop_price?: string;
  stop_trigger_method?: "mark_price" | "last_traded_price" | "spot_price";
  bracket_stop_loss_price?: string;
  bracket_take_profit_price?: string;
  bracket_stop_trigger_method?: "mark_price" | "last_traded_price" | "spot_price";
}

export interface DeltaFill {
  id: number | string;
  order_id: number | string;
  product_symbol: string;
  product_id: number;
  size: number | string;
  side: "buy" | "sell";
  price: string;
  commission: string;
  created_at: string;
  fill_type?: string;
}

export class CandleguardClient {
  constructor(private key = candleguardConfig.apiKey, private secret = candleguardConfig.apiSecret, private baseUrl = candleguardConfig.baseUrl) {}

  private sign(method: string, path: string, query = "", body = "") {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = crypto.createHmac("sha256", this.secret).update(`${method}${timestamp}${path}${query}${body}`).digest("hex");
    return { timestamp, signature };
  }

  async request(method: string, path: string, body?: unknown, query?: Record<string, string>) {
    if (!this.key || !this.secret) throw new Error("CANDLEGUARD_CREDENTIALS_MISSING");
    const qs = query ? "?" + new URLSearchParams(query).toString() : "";
    const payload = body === undefined ? "" : JSON.stringify(body);
    const { timestamp, signature } = this.sign(method, path, qs, payload);
    const res = await fetch(`${this.baseUrl}${path}${qs}`, {
      method,
      headers: { "api-key": this.key, timestamp, signature, "Content-Type": "application/json", "Accept": "application/json", "User-Agent": "candleguard/0.1.0" },
      body: payload || undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) throw new Error(json.message || `DELTA_${res.status}`);
    return json.result ?? json;
  }

  getProfile() { return this.request("GET", "/v2/profile"); }
  getProducts() { return this.request("GET", "/v2/products"); }
  getTradingPreferences() { return this.request("GET", "/v2/users/trading_preferences"); }
  async getCandles(symbol: string, resolution = "1m", nowSec = Math.floor(Date.now() / 1000)) {
    if (symbol !== "SOLUSD" || resolution !== "1m") throw new Error("CANDLEGUARD_MARKET_LOCKED");
    const end = nowSec;
    const start = end - 2000 * 60;
    const qs = new URLSearchParams({ symbol, resolution, start: String(start), end: String(end) }).toString();
    const url = `${this.baseUrl}/v2/history/candles?${qs}`;
    const res = await fetch(url, { headers: { "User-Agent": "candleguard/0.1.0" } });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) throw new Error(json.message || `DELTA_CANDLES_${res.status}`);
    const result = json.result ?? json;
    return Array.isArray(result) ? result : (result?.candles || []);
  }

  getOrderHistory() { return this.request("GET", "/v2/orders/history", undefined, { product_symbol: "SOLUSD" }); }
  getFills(pageSize = 100, after?: string) {
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new Error("FILL_PAGE_SIZE_INVALID");
    return this.request("GET", "/v2/fills", undefined, { product_ids: "SOLUSD", page_size: String(pageSize), ...(after ? { after } : {}) });
  }
  getPositions() { return this.request("GET", "/v2/positions/margined"); }
  getRealtimePosition(productId: number) {
    if (!Number.isInteger(productId) || productId <= 0) throw new Error("PRODUCT_ID_INVALID");
    return this.request("GET", "/v2/positions", undefined, { product_id: String(productId) });
  }
  getOpenOrders() { return this.request("GET", "/v2/orders", undefined, { state: "open", product_symbol: "SOLUSD" }); }
  getOrderById(id: number) {
    if (!Number.isInteger(id) || id <= 0) throw new Error("ORDER_ID_INVALID");
    return this.request("GET", `/v2/orders/${id}`);
  }

  /**
   * Exchange write primitives. Callers must first prove account identity, ownership,
   * hedge-mode capability, product metadata and risk sizing. This client intentionally
   * does not infer any of those permissions.
   */
  placeOrder(order: DeltaOrderRequest) {
    if (order.product_symbol !== "SOLUSD") throw new Error("CANDLEGUARD_MARKET_LOCKED");
    if (!Number.isInteger(order.size) || order.size <= 0) throw new Error("ORDER_SIZE_INVALID");
    if (!/^[a-zA-Z0-9_-]{1,32}$/.test(order.client_order_id)) throw new Error("CLIENT_ORDER_ID_INVALID");
    if (order.order_type === "limit_order" && (!order.limit_price || !Number.isFinite(Number(order.limit_price)) || Number(order.limit_price) <= 0)) throw new Error("LIMIT_PRICE_INVALID");
    if (order.reduce_only === true && order.bracket_stop_loss_price !== undefined) throw new Error("REDUCE_ONLY_BRACKET_NOT_SUPPORTED");
    return this.request("POST", "/v2/orders", order);
  }

  cancelOrder(input: { id: number; product_id: number; client_order_id?: string }) {
    if (!Number.isInteger(input.id) || input.id <= 0 || !Number.isInteger(input.product_id) || input.product_id <= 0) throw new Error("CANCEL_ORDER_ID_INVALID");
    return this.request("DELETE", "/v2/orders", input);
  }

  async verifyAccount(): Promise<{ ok: boolean; reason: string; profile?: any }> {
    const profile = await this.getProfile();
    const id = String(profile?.id || profile?.account_id || profile?.user_id || "");
    if (!candleguardConfig.accountId) return { ok: false, reason: "ACCOUNT_ID_NOT_CONFIGURED", profile };
    if (id && id !== candleguardConfig.accountId) return { ok: false, reason: "ACCOUNT_IDENTITY_MISMATCH", profile };
    return { ok: Boolean(id), reason: id ? "ACCOUNT_VERIFIED" : "ACCOUNT_ID_UNAVAILABLE", profile };
  }

  async hedgeCapability(): Promise<{ verified: boolean; reason: string }> {
    // Delta's documented trading-preferences payload has no position-mode field.
    // Do not infer hedge mode from unrelated preference fields or attempt a probe order.
    const preferences = await this.getTradingPreferences();
    const mode = preferences?.position_mode ?? preferences?.positionMode;
    if (mode === "hedge" || mode === "hedged") return { verified: true, reason: "HEDGE_MODE_CONFIRMED" };
    if (mode === "one_way" || mode === "one-way") return { verified: false, reason: "ONE_WAY_MODE_CONFIRMED" };
    return { verified: false, reason: "HEDGE_MODE_UNVERIFIED" };
  }
}
