export interface SizeInput {
  equity: number;
  available: number;
  entryPrice: number;
  stopLoss: number;
  leverage: number;
  marginFraction: number;
  riskFraction: number;
  contractValue: number;
  minSize: number;
  quantityPrecision: number;
  feeRate?: number;
  slippageRate?: number;
  extraCostPerContract?: number;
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
  riskBudget: number;
  estimatedRisk: number;
}

export function sizePosition(input: SizeInput): SizeResult {
  const equity = input.equity;
  const leverage = input.leverage;
  const contractValue = input.contractValue;
  const feeRate = input.feeRate ?? 0;
  const slippageRate = input.slippageRate ?? 0;
  const extraCostPerContract = input.extraCostPerContract ?? 0;
  const fail = (reason: string): SizeResult => ({
    ok: false, reason, allocatedMargin: 0, notional: 0, quantity: 0, leverage,
    actualMargin: 0, actualNotional: 0, riskBudget: 0, estimatedRisk: 0,
  });

  if (
    !(equity > 0) || !(input.available > 0) || !(input.entryPrice > 0) ||
    !(input.stopLoss > input.entryPrice) || !(leverage >= 1) ||
    !(contractValue > 0) || !(input.marginFraction > 0) ||
    !(input.riskFraction > 0 && input.riskFraction <= 0.01) ||
    !(input.minSize > 0) || !Number.isInteger(input.quantityPrecision) ||
    input.quantityPrecision < 0 || feeRate < 0 || slippageRate < 0 ||
    extraCostPerContract < 0
  ) return fail("INVALID_INPUT");

  const usable = Math.min(input.available, equity);
  const marginCap = Math.min(equity * input.marginFraction, usable * input.marginFraction);
  const riskBudget = equity * input.riskFraction;
  const priceRiskPerContract = (input.stopLoss - input.entryPrice) * contractValue;
  const roundTripFeesPerContract = (input.entryPrice + input.stopLoss) * contractValue * feeRate;
  const roundTripSlippagePerContract = (input.entryPrice + input.stopLoss) * contractValue * slippageRate;
  const riskPerContract = priceRiskPerContract + roundTripFeesPerContract +
    roundTripSlippagePerContract + extraCostPerContract;
  if (!(riskPerContract > 0) || !Number.isFinite(riskPerContract)) return fail("INVALID_RISK_PER_CONTRACT");

  const riskQuantity = riskBudget / riskPerContract;
  const marginQuantity = (marginCap * leverage) / (input.entryPrice * contractValue);
  const rawQuantity = Math.min(riskQuantity, marginQuantity);
  const factor = Math.pow(10, input.quantityPrecision);
  const quantity = Math.floor(rawQuantity * factor + 1e-12) / factor;
  if (quantity < input.minSize) return fail("MIN_SIZE_EXCEEDS_RISK_OR_MARGIN_CAP");

  const actualNotional = quantity * contractValue * input.entryPrice;
  const actualMargin = actualNotional / leverage;
  const estimatedRisk = quantity * riskPerContract;
  if (actualMargin > marginCap + 1e-8) return fail("ROUNDED_SIZE_EXCEEDS_MARGIN_CAP");
  if (estimatedRisk > riskBudget + 1e-8) return fail("ROUNDED_SIZE_EXCEEDS_RISK_BUDGET");

  return {
    ok: true,
    allocatedMargin: Number(marginCap.toFixed(4)),
    notional: Number(actualNotional.toFixed(4)),
    quantity,
    leverage,
    actualMargin: Number(actualMargin.toFixed(4)),
    actualNotional: Number(actualNotional.toFixed(4)),
    riskBudget: Number(riskBudget.toFixed(4)),
    estimatedRisk: Number(estimatedRisk.toFixed(4)),
  };
}
