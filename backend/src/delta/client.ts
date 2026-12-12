import crypto from "crypto";
import { config } from "../config.js";
import { logger } from "../logger.js";

export interface DeltaProduct {
  id: number;
  symbol: string;
  description?: string;
  contract_type: string;
  state: string;
  trading_status?: string;
  tick_size?: string;
  contract_value?: string;
  notional_type?: string;
  minimum_order_size?: string;
  quantity_precision?: number;
  price_precision?: number;
  initial_margin?: string;
  maintenance_margin?: string;
  max_leverage?: number;
  settlement_time?: string;
  expiry_time?: string;
}

export class DeltaApiError extends Error {
  status: number;
  code: string | null;
  deltaMessage: string | null;
  body: unknown;

  constructor(status: number, body: any) {
    const error = body?.error;
    const code = typeof error === "string" ? error : error?.code || body?.code || null;
    const message = body?.message || error?.message || (typeof error === "string" ? error : null) || body?.raw || null;
    super(message || code || `Delta API error (${status})`);
    this.name = "DeltaApiError";
    this.status = status;
    this.code = code;
    this.deltaMessage = message;
    this.body = body;
  }
}

export class DeltaClient {
  private baseUrl = config.DELTA_API_BASE_URL.replace(/\/$/, "");

  private sign(method: string, path: string, query = "", body = ""): { timestamp: string; signature: string } {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signatureData = `${method.toUpperCase()}${timestamp}${path}${query}${body}`;
    const signature = crypto.createHmac("sha256", config.DELTA_API_SECRET).update(signatureData).digest("hex");
    return { timestamp, signature };
  }

  private async request<T>(method: string, path: string, body?: unknown, query?: Record<string, string | number>): Promise<T> {
    const qs = query ? "?" + new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString() : "";
    const payload = body ? JSON.stringify(body) : "";
    const { timestamp, signature } = this.sign(method, path, qs, payload);

    const headers: Record<string, string> = {
      "api-key": config.DELTA_API_KEY,
      timestamp,
      signature,
      "Content-Type": "application/json",
      "User-Agent": "shortline/0.1.0",
    };

    const url = `${this.baseUrl}${path}${qs}`;
    const res = await fetch(url, { method, headers, body: payload || undefined });
    const raw = await res.text();
    let json: any = {};
    try { json = raw ? JSON.parse(raw) : {}; } catch { json = { raw }; }

    if (!res.ok || json.success === false) {
      const err = new DeltaApiError(res.status, json);
      logger.error({ method, path, url, status: err.status, code: err.code, message: err.deltaMessage, body: json }, "Delta API error");
      throw err;
    }
    return (json.result ?? json) as T;
  }

  async getProducts(): Promise<DeltaProduct[]> {
    return this.request<DeltaProduct[]>("GET", "/v2/products");
  }

  async getProductBySymbol(symbol: string): Promise<DeltaProduct | null> {
    try {
      return await this.request<DeltaProduct>("GET", `/v2/products/${symbol}`);
    } catch {
      return null;
    }
  }

  async getTickers(): Promise<any[]> {
    return this.request("GET", "/v2/tickers");
  }

  async getTicker(symbol: string): Promise<any> {
    return this.request("GET", `/v2/tickers/${symbol}`);
  }

  async getCandles(symbol: string, resolution: string, start?: number, end?: number): Promise<any[]> {
    const now = Math.floor(Date.now() / 1000);
    const windowSec = resolution === "15m" ? 2 * 24 * 60 * 60 : 24 * 60 * 60;
    const startSec = Math.floor(Number(start ?? now - windowSec));
    const endSec = Math.floor(Number(end ?? now));
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec >= endSec) {
      throw new Error("Invalid candle window");
    }
    const query: Record<string, string | number> = {
      symbol,
      resolution,
      start: String(startSec),
      end: String(endSec),
    };
    const candles = await this.request<any[]>("GET", "/v2/history/candles", undefined, query);
    if (!Array.isArray(candles)) return [];
    return [...candles].sort((a, b) => Number(a.time || 0) - Number(b.time || 0));
  }

  async getWalletBalances(): Promise<any[]> {
    return this.request("GET", "/v2/wallet/balances");
  }

  async getPositions(): Promise<any[]> {
    return this.request("GET", "/v2/positions/margined");
  }

  async getOrderHistory(pageSize = 100): Promise<any[]> {
    const result = await this.request<any>("GET", "/v2/orders/history", undefined, { page_size: pageSize });
    return Array.isArray(result) ? result : [];
  }

  async getOpenOrders(productId?: number): Promise<any[]> {
    const states = ["open", "pending"];
    const all: any[] = [];
    for (const state of states) {
      const query: Record<string, string | number> = { state };
      if (productId) query.product_id = productId;
      const batch = await this.request<any[]>("GET", "/v2/orders", undefined, query);
      if (Array.isArray(batch)) all.push(...batch);
    }
    const seen = new Set<string>();
    return all.filter((order) => {
      const id = String(order?.id ?? "");
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }

  async placeOrder(order: {
    product_id: number;
    size: number | string;
    side: "buy" | "sell";
    order_type: "market_order" | "limit_order";
    limit_price?: string;
    reduce_only?: "true" | "false";
    stop_order_type?: "stop_loss_order" | "take_profit_order";
    stop_price?: string;
    stop_trigger_method?: "mark_price" | "last_traded_price" | "spot_price";
    client_order_id?: string;
    time_in_force?: "gtc" | "ioc";
  }): Promise<any> {
    logger.info({
      productId: order.product_id,
      side: order.side,
      quantity: order.size,
      orderType: order.order_type,
      limitPrice: order.limit_price,
      stopPrice: order.stop_price,
      stopTrigger: order.stop_trigger_method,
      reduceOnly: order.reduce_only,
      clientOrderId: order.client_order_id,
    }, "Submitting Delta order");
    return this.request("POST", "/v2/orders", order);
  }

  async placeBracketOrder(order: {
    product_id: number;
    product_symbol: string;
    stop_loss_price: string;
    stop_loss_limit_price: string;
    take_profit_price: string;
    take_profit_limit_price: string;
  }): Promise<any> {
    const body = {
      product_id: order.product_id,
      product_symbol: order.product_symbol,
      stop_loss_order: {
        order_type: "limit_order",
        stop_price: order.stop_loss_price,
        limit_price: order.stop_loss_limit_price,
      },
      take_profit_order: {
        order_type: "limit_order",
        stop_price: order.take_profit_price,
        limit_price: order.take_profit_limit_price,
      },
      bracket_stop_trigger_method: "mark_price",
    };
    logger.info({
      productId: order.product_id,
      symbol: order.product_symbol,
      stopLoss: order.stop_loss_price,
      takeProfit: order.take_profit_price,
    }, "Submitting Delta bracket protection");
    return this.request("POST", "/v2/orders/bracket", body);
  }

  async cancelOrder(id: number | string): Promise<any> {
    return this.request("DELETE", "/v2/orders", { id });
  }

  async setLeverage(productId: number, leverage: number): Promise<any> {
    return this.request("POST", `/v2/products/${productId}/orders/leverage`, { leverage: String(leverage) });
  }

  async getProfile(): Promise<any> {
    return this.request("GET", "/v2/profile");
  }
}
