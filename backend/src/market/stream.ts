import WebSocket from "ws";
import { config } from "../config.js";
import { logger } from "../logger.js";

export class MarketDataStream {
  private ws: WebSocket | null = null;
  private lastUpdate = 0;

  connect(symbols: string[]) {
    const url = "wss://socket.india.delta.exchange";
    this.ws = new WebSocket(url);

    this.ws.on("open", () => {
      logger.info("Market data WebSocket connected");
      this.ws?.send(JSON.stringify({
        type: "subscribe",
        payload: { channels: [{ name: "v2/ticker", symbols }] },
      }));
    });

    this.ws.on("message", (data) => {
      this.lastUpdate = Date.now();
    });

    this.ws.on("error", (err) => logger.error(err, "WebSocket error"));
    this.ws.on("close", () => logger.warn("WebSocket closed"));
  }

  isFresh(): boolean {
    return Date.now() - this.lastUpdate < config.MARKET_DATA_STALE_SECONDS * 1000;
  }
}
