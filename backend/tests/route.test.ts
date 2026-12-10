import { describe, it, expect, vi, afterEach } from "vitest";
import { DeltaClient, DeltaApiError } from "../src/delta/client.js";

describe("Delta order route", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sets leverage on /v2/products/{id}/orders/leverage and does not use the missing /v2/orders/leverage route", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ success: true, result: { leverage: "3" } }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new DeltaClient();
    await client.setLeverage(58203, 3);
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain("/v2/products/58203/orders/leverage");
    expect(url).not.toContain("/v2/orders/leverage");
    const init = fetchMock.mock.calls[0][1];
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ leverage: "3" });
  });

  it("keeps a non-JSON 404 body so the rejection is diagnosable", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => "Not Found",
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new DeltaClient();
    await expect(client.setLeverage(1, 3)).rejects.toBeInstanceOf(DeltaApiError);
    try {
      await client.setLeverage(1, 3);
    } catch (err) {
      expect(err).toBeInstanceOf(DeltaApiError);
      expect((err as DeltaApiError).status).toBe(404);
      expect((err as DeltaApiError).deltaMessage).toBe("Not Found");
    }
  });
});
