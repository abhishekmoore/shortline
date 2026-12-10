export interface SizeInput {
  equity: number;
  available: number;
  entryPrice: number;
  leverage: number;
  marginFraction: number;
  contractValue: number;
  minSize: number;
  quantityPrecision: number;
}

export interface SizeResult {
  ok: boolean;
  reason?: string;
  allocatedMargin: number;
  notional: number;
  quantity: number;
  leverage: number;
  actualMargin: number;
  actualNotional: number;
}

export function sizePosition(input: SizeInput): SizeResult {
  const equity = input.equity;
  const leverage = input.leverage;
  const contractValue = input.contractValue > 0 ? input.contractValue : 1;
  const fail = (reason: string): SizeResult => ({
    ok: false, reason, allocatedMargin: 0, notional: 0, quantity: 0, leverage, actualMargin: 0, actualNotional: 0,
  });
  if (!(equity > 0) || !(input.available > 0) || !(input.entryPrice > 0) || !(leverage >= 1)) return fail("INVALID_INPUT");

  const cap = equity * input.marginFraction;
  const usable = Math.min(input.available, equity);
  const allocatedMargin = Math.min(usable * input.marginFraction, cap);
  const targetNotional = allocatedMargin * leverage;
  const rawContracts = targetNotional / (input.entryPrice * contractValue);
  const factor = Math.pow(10, Math.max(0, input.quantityPrecision));
  let quantity = Math.floor(rawContracts * factor) / factor;
  if (input.quantityPrecision === 0) quantity = Math.floor(quantity);
  if (quantity < input.minSize) return fail("MIN_SIZE_EXCEEDS_CAP");

  const actualNotional = quantity * contractValue * input.entryPrice;
  const actualMargin = actualNotional / leverage;
  if (actualMargin > cap + 1e-8) return fail("ROUNDED_SIZE_EXCEEDS_CAP");

  return {
    ok: true,
    allocatedMargin: Number(allocatedMargin.toFixed(4)),
    notional: Number(targetNotional.toFixed(4)),
    quantity,
    leverage,
    actualMargin: Number(actualMargin.toFixed(4)),
    actualNotional: Number(actualNotional.toFixed(4)),
  };
}
