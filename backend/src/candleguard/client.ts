import crypto from "crypto";
import { candleguardConfig } from "./config.js";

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
    const payload = body ? JSON.stringify(body) : "";
    const { timestamp, signature } = this.sign(method, path, qs, payload);
    const res = await fetch(`${this.baseUrl}${path}${qs}`, {
      method,
      headers: { "api-key": this.key, timestamp, signature, "Content-Type": "application/json", "User-Agent": "candleguard/0.1.0" },
      body: payload || undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) throw new Error(json.message || `DELTA_${res.status}`);
    return json.result ?? json;
  }

  getProfile() { return this.request("GET", "/v2/profile"); }
  getProducts() { return this.request("GET", "/v2/products"); }
  getCandles(symbol: string, resolution = "1m") { return this.request("GET", "/v2/history/candles", undefined, { symbol, resolution }); }
  getPositions() { return this.request("GET", "/v2/positions/margined"); }
  getOpenOrders() { return this.request("GET", "/v2/orders", undefined, { state: "open" }); }
  getTicker(symbol: string) { return this.request("GET", `/v2/tickers/${symbol}`); }
  getOrder(orderId: string) { return this.request("GET", `/v2/orders/${orderId}`); }
  placeOrder(body: Record<string, unknown>) { return this.request("POST", "/v2/orders", body); }
  cancelOrder(orderId: string) { return this.request("DELETE", `/v2/orders/${orderId}`); }

  async verifyAccount(): Promise<{ ok: boolean; reason: string; profile?: any }> {
    const profile = await this.getProfile();
    const id = String(profile?.id || profile?.account_id || profile?.user_id || "");
    if (!candleguardConfig.accountId) return { ok: false, reason: "ACCOUNT_ID_NOT_CONFIGURED", profile };
    if (id && id !== candleguardConfig.accountId) return { ok: false, reason: "ACCOUNT_IDENTITY_MISMATCH", profile };
    return { ok: Boolean(id), reason: id ? "ACCOUNT_VERIFIED" : "ACCOUNT_ID_UNAVAILABLE", profile };
  }

  async hedgeCapability(): Promise<{ verified: boolean; reason: string }> {
    return { verified: false, reason: "HEDGE_MODE_UNVERIFIED_NO_ORDER_PROBE" };
  }
}
