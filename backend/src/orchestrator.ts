import { DeltaClient } from "./delta/client.js";
import { selectFuturesWallet } from "./delta/wallet.js";
import { RiskEngine } from "./risk/engine.js";
import { DatabaseManager } from "./db/schema.js";
import { ScannerAgent } from "./agents/scanner.js";
import { TechnicalShortAgent } from "./agents/technical.js";
import { SentimentAgent, CapitalRotationAgent, TrapAuditorAgent, PerformanceAgent } from "./agents/index.js";
import { TradePlanner } from "./execution/planner.js";
import { ExecutionEngine } from "./execution/engine.js";
import { PositionManager, validatePositions, positionSize } from "./position/manager.js";
import { logger } from "./logger.js";
import { config } from "./config.js";
import { recordActivity } from "./activity.js";

export type OperatingState = "STOPPED" | "STARTING" | "RUNNING" | "PAUSING" | "PAUSED" | "STOPPING";

export function shouldRouteToTrap(technicalDecision: string, earlyMomentum: boolean): boolean {
  return technicalDecision === "SHORT" || earlyMomentum;
}

export function markPositionLockHeld(trail: any) {
  if (!trail) return trail;
  trail.status = "WAITING";
  trail.steps.push({
    agent: "pipeline",
    decision: "WAITING",
    evidence: "position lock held",
    reason: "Single-position lock is already held",
    ts: new Date().toISOString(),
  });
  return trail;
}

export class Orchestrator {
  private delta = new DeltaClient();
  private risk = new RiskEngine();
  private db = new DatabaseManager();
  private positions = new PositionManager(this.delta, this.db);
  private planner = new TradePlanner(this.delta);
  private execution = new ExecutionEngine(this.delta, this.positions);

  private scanner = new ScannerAgent(this.delta);
  private technical = new TechnicalShortAgent();
  private sentiment = new SentimentAgent();
  private rotation = new CapitalRotationAgent();
  private trap = new TrapAuditorAgent();
  private performance = new PerformanceAgent();
  private agents = [this.sentiment, this.rotation, this.scanner, this.trap, this.technical, this.performance];

  private state: OperatingState = "STOPPED";
  private entriesEnabled = false;
  private loopPromise: Promise<void> | null = null;
  private lastCandidates: any[] = [];
  private lastTrail: any[] = [];
  private availableBalance = 0;
  private walletEquity = 0;
  private openPositionCount = 0;
  private exposureUncertain = false;
  private lastError: string | null = null;
  private profitExitInProgress = false;
  private seenSignals = new Set<string>();
  private plannerStatus = { status: "IDLE", activity: "idle", lastResult: null as unknown };

  private transitionLock = false;
  private executionInProgress = false;
  private entryBlockReason: string | null = null;
  private protectionStatus: { verified: boolean; error?: string; checkedAt?: string } = { verified: false };

  constructor(deps?: { delta: DeltaClient; db: DatabaseManager }) {
    if (deps) {
      this.delta = deps.delta;
      this.db = deps.db;
      this.positions = new PositionManager(this.delta, this.db);
      this.planner = new TradePlanner(this.delta);
      this.execution = new ExecutionEngine(this.delta, this.positions);
    }
  }

  async start(): Promise<{ ok: boolean; state: OperatingState; error?: string }> {
    if (this.transitionLock) return { ok: false, state: this.state, error: "transition_in_progress" };
    if (this.state === "STARTING" || this.state === "RUNNING" || this.state === "PAUSING" || this.state === "STOPPING") {
      return { ok: false, state: this.state, error: "invalid_transition" };
    }
    this.transitionLock = true;
    this.state = "STARTING";
    this.entriesEnabled = false;
    this.lastError = null;
    recordActivity({ severity: "info", component: "orchestrator", message: "START requested — reconciling first" });

    try {
      const recon = await this.positions.reconcile();
      const failed = recon.openPositions < 0 || recon.unresolvedOrders < 0;
      this.exposureUncertain = failed;
      this.openPositionCount = Math.max(0, recon.openPositions);
      this.entriesEnabled = false;
      if (failed) {
        this.lastError = "reconciliation_failed";
        this.state = "STOPPED";
        recordActivity({ severity: "error", component: "orchestrator", message: "START blocked — reconciliation failed", details: { recon } });
        return { ok: false, state: this.state, error: "reconciliation_failed" };
      }
      const lock = await this.positions.reconcileLock("startup_exchange_flat", this.executionInProgress);
      const exchangeFlat = recon.flat && recon.openPositions === 0 && recon.unresolvedOrders === 0;
      if (lock.action === "blocked") {
        this.entriesEnabled = false;
        this.exposureUncertain = true;
        this.lastError = lock.reason;
      } else if (lock.action === "held") {
        this.entriesEnabled = false;
      } else if (exchangeFlat && !this.executionInProgress && lock.reason === "lock_not_held") {
        this.entriesEnabled = true;
        this.exposureUncertain = false;
      } else {
        this.entriesEnabled = false;
        this.exposureUncertain = lock.action !== "released";
      }
      recordActivity({
        severity: "info",
        component: "orchestrator",
        message: this.entriesEnabled ? "reconciliation flat — entries enabled" : "reconciliation found exposure — entries disabled",
        details: { openPositions: recon.openPositions, unresolvedOrders: recon.unresolvedOrders, lock },
      });
      this.state = "RUNNING";
      if (!this.loopPromise) this.loopPromise = this.loop();
      return { ok: true, state: this.state };
    } finally {
      this.transitionLock = false;
    }
  }

  async pause(): Promise<{ ok: boolean; state: OperatingState; error?: string }> {
    if (this.transitionLock) return { ok: false, state: this.state, error: "transition_in_progress" };
    if (this.state !== "RUNNING") return { ok: false, state: this.state, error: "invalid_transition" };
    this.transitionLock = true;
    this.state = "PAUSING";
    this.entriesEnabled = false;
    recordActivity({ severity: "info", component: "orchestrator", message: "PAUSE — new entries disabled; protective orders preserved" });
    await this.verifyOpenProtection();
    await this.resolveLockOnHalt("pause_exchange_flat");
    this.state = "PAUSED";
    this.transitionLock = false;
    return { ok: true, state: this.state };
  }

  async stop(): Promise<{ ok: boolean; state: OperatingState; error?: string }> {
    if (this.transitionLock) return { ok: false, state: this.state, error: "transition_in_progress" };
    if (this.state === "STOPPED" && !this.db.isPositionLockHeld()) return { ok: true, state: this.state };
    if (this.state === "STOPPING") return { ok: false, state: this.state, error: "already_stopping" };
    this.transitionLock = true;
    this.state = "STOPPING";
    this.entriesEnabled = false;
    recordActivity({ severity: "info", component: "orchestrator", message: "STOP — scanning stopped; protective orders preserved; management continues while exposure exists" });
    await this.verifyOpenProtection();
    const lock = await this.resolveLockOnHalt("halt_exchange_flat");
    const exposure = await this.hasLiveExposure();
    if (!exposure && !this.exposureUncertain && lock !== "held" && lock !== "blocked") {
      this.state = "STOPPED";
      recordActivity({ severity: "info", component: "orchestrator", message: "STOPPED — flat and reconciled" });
    } else {
      this.entriesEnabled = false;
    }
    this.transitionLock = false;
    return { ok: true, state: this.state };
  }

  private async resolveLockOnHalt(reason: string): Promise<"released" | "held" | "blocked"> {
    const result = await this.positions.reconcileLock(reason, this.executionInProgress);
    if (result.action === "blocked" || result.action === "held") {
      this.entriesEnabled = false;
      if (result.action === "blocked") this.exposureUncertain = true;
    }
    return result.action;
  }

  private async verifyOpenProtection() {
    try {
      const positions = await this.delta.getPositions();
      const validated = validatePositions(positions);
      if (!validated.ok) {
        this.protectionStatus = { verified: false, error: validated.reason, checkedAt: new Date().toISOString() };
        recordActivity({ severity: "error", component: "protection", message: "protection check blocked — invalid position data" });
        return;
      }
      if (validated.open === 0) {
        this.protectionStatus = { verified: true, checkedAt: new Date().toISOString() };
        return;
      }
      const open = (positions as any[]).filter((p) => {
        const size = positionSize(p);
        return size !== null && Math.abs(size) > 0;
      });
      for (const p of open) {
        const productId = p.product_id;
        const size = positionSize(p);
        if (!productId || size === null) {
          this.protectionStatus = { verified: false, error: !productId ? "missing_product_id" : "INVALID_POSITION_SIZE", checkedAt: new Date().toISOString() };
          recordActivity({ severity: "error", component: "protection", symbol: p.product_symbol || p.symbol, message: "cannot verify protection — invalid position data" });
          continue;
        }
        const check = await this.positions.verifyProtectiveOrders(productId, Math.abs(size));
        this.protectionStatus = { verified: check.verified && check.slPresent && check.tpPresent, error: check.error, checkedAt: new Date().toISOString() };
        if (!check.verified) {
          recordActivity({ severity: "error", component: "protection", symbol: p.product_symbol || p.symbol, message: "protection check failed — not claiming verified", details: { error: check.error } });
        } else if (!check.slPresent || !check.tpPresent) {
          recordActivity({ severity: "error", component: "protection", symbol: p.product_symbol || p.symbol, message: "protective orders missing", details: { slPresent: check.slPresent, tpPresent: check.tpPresent } });
        } else {
          recordActivity({ severity: "info", component: "protection", symbol: p.product_symbol || p.symbol, message: "protective orders present", details: { slPresent: true, tpPresent: true } });
        }
      }
    } catch (err: any) {
      this.protectionStatus = { verified: false, error: err?.message || "PROTECTION_CHECK_FAILED", checkedAt: new Date().toISOString() };
      recordActivity({ severity: "error", component: "protection", message: "protection verification failed — not claiming verified", details: { error: this.protectionStatus.error } });
    }
  }

  private async hasLiveExposure(): Promise<boolean> {
    try {
      const recon = await this.positions.reconcile();
      if (recon.openPositions < 0 || recon.unresolvedOrders < 0) {
        this.exposureUncertain = true;
        return true;
      }
      this.exposureUncertain = false;
      this.openPositionCount = recon.openPositions;
      return recon.openPositions > 0 || recon.unresolvedOrders > 0;
    } catch {
      this.exposureUncertain = true;
      return true;
    }
  }

  private async loop() {
    while (this.state !== "STOPPED") {
      try {
        if (this.state === "STOPPING") {
          await this.verifyOpenProtection();
          const exposure = await this.hasLiveExposure();
          if (!exposure && !this.exposureUncertain) {
            this.state = "STOPPED";
            recordActivity({ severity: "info", component: "orchestrator", message: "STOPPED — flat and reconciled" });
            break;
          }
          await new Promise((r) => setTimeout(r, 5000));
          continue;
        }

        if (this.state !== "RUNNING" && this.state !== "PAUSED") {
          await new Promise((r) => setTimeout(r, 5000));
          continue;
        }

        if (this.state === "PAUSED") {
          await this.verifyOpenProtection();
        }

        try {
          const count = await this.positions.getOpenPositionCount();
          this.openPositionCount = count;
          this.exposureUncertain = false;
        } catch {
          this.exposureUncertain = true;
          this.entriesEnabled = false;
          recordActivity({ severity: "error", component: "orchestrator", message: "position query failed — entries blocked" });
        }

        if (this.openPositionCount > 0 && !this.profitExitInProgress) {
          this.profitExitInProgress = true;
          try {
            const holdExit = await this.positions.exitIfMaxHold();
            if (holdExit.exited) {
              recordActivity({ severity: "info", component: "exit", symbol: holdExit.symbol, message: "EXIT — maximum holding time reached", details: { heldSec: holdExit.heldSec } });
            } else if (holdExit.reason) {
              recordActivity({ severity: "error", component: "exit", symbol: holdExit.symbol, message: "max-hold exit did not confirm flat — protective orders preserved", details: { reason: holdExit.reason } });
            }
            const profitExit = await this.positions.exitIfMarginRoi();
            if (profitExit.exited) {
              this.openPositionCount = 0;
              recordActivity({ severity: "info", component: "exit", symbol: profitExit.symbol, message: "EXIT — margin ROI reached 2%", details: { roi: profitExit.roi } });
            } else if (profitExit.reason) {
              recordActivity({ severity: "error", component: "exit", symbol: profitExit.symbol, message: "margin ROI exit did not confirm flat — protective orders preserved", details: { roi: profitExit.roi, reason: profitExit.reason } });
            }
          } catch (err: any) {
            recordActivity({ severity: "error", component: "exit", message: "margin ROI check failed", details: { error: err?.message || "failed" } });
          } finally {
            this.profitExitInProgress = false;
          }
        }

        try {
          const balances = await this.delta.getWalletBalances();
          const wallet = selectFuturesWallet(balances);
          if (wallet.availableBalance !== null) this.availableBalance = wallet.availableBalance;
          if (wallet.balance !== null) this.walletEquity = wallet.balance;
        } catch {
          recordActivity({ severity: "warn", component: "orchestrator", message: "wallet refresh failed" });
        }

        if (this.state === "RUNNING") {
          await Promise.all([
            this.sentiment.execute().catch(() => {}),
            this.rotation.execute().catch(() => {}),
            this.performance.execute().catch(() => {}),
          ]);
          const scanned = await this.scanner.run().catch(() => []);
          this.lastCandidates = Array.isArray(scanned) ? scanned : [];
          this.lastTrail = this.lastCandidates.slice(0, 8).map((c) => ({
            symbol: c.symbol,
            price: c.lastClose ?? null,
            score: c.score ?? null,
            rsi14: c.rsi14 ?? null,
            ema20: c.ema20 ?? null,
            ema50: c.ema50 ?? null,
            atr: c.atr ?? null,
            status: "SCREENED",
            sentiment: "NOT EVALUATED",
            rotation: "NOT EVALUATED",
            technical: "NOT EVALUATED",
            trap: "NOT EVALUATED",
            risk: "NOT EVALUATED",
            steps: [
              { agent: "MarketScanner", decision: "SCREENED", evidence: `score ${c.score}`, reason: "Eligible futures contract evaluated by scanner", ts: new Date().toISOString() },
            ],
          }));
          recordActivity({
            severity: "info",
            component: "MarketScanner",
            message: "candidate ranking",
            details: { count: this.lastCandidates.length, top: this.lastCandidates[0]?.symbol ?? null },
          });
        }

        if (this.state === "RUNNING" && !this.executionInProgress) {
          try {
            const recon = await this.positions.reconcile();
            if (recon.openPositions < 0 || recon.unresolvedOrders < 0) {
              this.entriesEnabled = false;
              this.exposureUncertain = true;
              this.entryBlockReason = "exchange reconciliation failed";
            } else if (recon.openPositions > 0) {
              this.entriesEnabled = false;
              this.exposureUncertain = false;
              this.openPositionCount = recon.openPositions;
              this.entryBlockReason = "an exchange position is still open";
            } else if (recon.unresolvedOrders > 0) {
              this.entriesEnabled = false;
              this.exposureUncertain = false;
              this.entryBlockReason = "unresolved open or pending orders remain";
            } else if (this.db.isPositionLockHeld()) {
              const lock = await this.positions.reconcileLock("cycle_exchange_flat", this.executionInProgress);
              if (lock.action === "blocked" || lock.action === "held") {
                this.entriesEnabled = false;
                this.exposureUncertain = lock.action === "blocked";
                this.entryBlockReason = lock.reason || "position lock is held";
              } else {
                this.entriesEnabled = true;
                this.exposureUncertain = false;
                this.openPositionCount = 0;
                this.entryBlockReason = null;
              }
            } else {
              this.entriesEnabled = true;
              this.exposureUncertain = false;
              this.openPositionCount = 0;
              this.entryBlockReason = null;
            }
          } catch {
            this.entriesEnabled = false;
            this.exposureUncertain = true;
            this.entryBlockReason = "exchange reconciliation failed";
          }
        }

        if (this.state === "RUNNING" && this.openPositionCount > 0 && !this.executionInProgress) {
          try {
            const live = await this.delta.getPositions();
            const open = (Array.isArray(live) ? live : []).filter((pos: any) => {
              const size = positionSize(pos);
              return size !== null && Math.abs(size) > 0;
            });
            for (const pos of open) {
              const result = await this.positions.ensureProtection(pos);
              this.protectionStatus = { verified: result.ok, error: result.error, checkedAt: new Date().toISOString() };
              recordActivity({
                severity: result.ok ? "info" : "error",
                component: "protection",
                symbol: pos.product_symbol || pos.symbol,
                message: result.ok ? "bracket protection placed" : "bracket protection failed",
                details: result,
              });
            }
          } catch (err: any) {
            this.protectionStatus = { verified: false, error: err?.message || "protection placement failed", checkedAt: new Date().toISOString() };
          }
        }

        if (this.state === "RUNNING") {
          const gate = this.entryGateReason();
          if (gate) {
            this.technical.note("WAITING", `not evaluating entries — ${gate}`, gate);
            this.trap.note("WAITING", `not evaluating entries — ${gate}`, gate);
            this.plannerStatus = { status: "WAITING", activity: gate, lastResult: { reason: gate } };
            for (const trail of this.lastTrail) {
              trail.status = "WAITING";
              trail.steps.push({ agent: "pipeline", decision: "WAITING", evidence: gate, reason: `Technical and execution did not run: ${gate}`, ts: new Date().toISOString() });
            }
            recordActivity({ severity: "warn", component: "orchestrator", message: "entry pipeline skipped", details: { reason: gate, candidates: this.lastCandidates.length } });
          } else {
            for (const cand of this.lastCandidates.slice(0, 3)) {
            const tech = await this.technical.run(cand) as any;
            const routeToTrap = shouldRouteToTrap(tech.decision, cand.earlyMomentum === true);
            recordActivity({ severity: "info", component: "TechnicalShort", symbol: cand.symbol, message: tech.decision, details: { ...tech, earlyMomentum: cand.earlyMomentum === true, routeToTrap } });
            const trail = this.lastTrail.find((t) => t.symbol === cand.symbol);
            if (trail) {
              trail.technical = tech.decision;
              trail.status = routeToTrap
                ? (tech.decision === "SHORT" ? "TECHNICAL_SHORT" : "EARLY_MOMENTUM_ROUTED")
                : "TECHNICAL_WAIT";
              trail.steps.push({ agent: "TechnicalShort", decision: tech.decision, evidence: `ema20 ${cand.ema20} ema50 ${cand.ema50} rsi ${cand.rsi14}`, reason: tech.reason || "technical evaluation", ts: new Date().toISOString() });
              if (!routeToTrap) trail.steps.push({ agent: "pipeline", decision: "WAITING", evidence: "did not proceed", reason: "Technical analyst returned WAIT and candidate was not early momentum", ts: new Date().toISOString() });
              else if (tech.decision !== "SHORT") trail.steps.push({ agent: "pipeline", decision: "ROUTED", evidence: "early momentum candidate", reason: "Early momentum bypassed the legacy technical filter; TrapAuditor and planner checks still apply", ts: new Date().toISOString() });
            }
            if (!routeToTrap) continue;
            const trapResult = await this.trap.run(cand) as any;
            if (trapResult.veto) {
              recordActivity({ severity: "warn", component: "TrapAuditor", symbol: cand.symbol, message: "VETO", details: trapResult });
              const trail = this.lastTrail.find((t) => t.symbol === cand.symbol);
              if (trail) {
                trail.status = "TRAP_VETO";
                trail.trap = "VETO";
                trail.steps.push({ agent: "TrapAuditor", decision: "VETO", evidence: `rsi ${cand.rsi14} score ${cand.score}`, reason: trapResult.reason || "trap veto", ts: new Date().toISOString() });
                trail.steps.push({ agent: "pipeline", decision: "REJECTED", evidence: "did not proceed", reason: "Trap auditor vetoed the candidate", ts: new Date().toISOString() });
              }
              continue;
            }
            if (this.availableBalance <= 0) {
              const trail = this.lastTrail.find((t) => t.symbol === cand.symbol);
              if (trail) {
                trail.status = "WAITING";
                trail.steps.push({ agent: "pipeline", decision: "WAITING", evidence: `availableBalance ${this.availableBalance}`, reason: "USD futures available balance is unavailable or zero", ts: new Date().toISOString() });
              }
              continue;
            }

            this.plannerStatus = { status: "RUNNING", activity: `planning ${cand.symbol}`, lastResult: null };
            const product = await this.delta.getProductBySymbol(cand.symbol).catch(() => null);
            const nowSec = Math.floor(Date.now() / 1000);
            const candles1m = await this.delta.getCandles(cand.symbol, "1m", nowSec - 6 * 60 * 60, nowSec).catch(() => []);
            const candles5m = await this.delta.getCandles(cand.symbol, "5m", nowSec - 24 * 60 * 60, nowSec).catch(() => []);
            const candles15m = await this.delta.getCandles(cand.symbol, "15m", nowSec - 2 * 24 * 60 * 60, nowSec).catch(() => []);
            const candles1h = await this.delta.getCandles(cand.symbol, "1h", nowSec - 7 * 24 * 60 * 60, nowSec).catch(() => []);
            const ticker = await this.delta.getTicker(cand.symbol).catch(() => ({}));
            const planned = await this.planner.plan(cand.symbol, cand.productId, cand.lastClose, cand.atr, this.availableBalance, product, this.walletEquity || this.availableBalance, {
              candles1m: Array.isArray(candles1m) ? candles1m.map((c: any) => ({ time: Number(c.time), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close), volume: Number(c.volume || 0) })) : [],
              candles5m: Array.isArray(candles5m) ? candles5m.map((c: any) => ({ time: Number(c.time), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close), volume: Number(c.volume || 0) })) : [],
              candles15m: Array.isArray(candles15m) ? candles15m.map((c: any) => ({ time: Number(c.time), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close) })) : [],
              candles1h: Array.isArray(candles1h) ? candles1h.map((c: any) => ({ time: Number(c.time), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close) })) : [],
              bid: Number(ticker?.quotes?.best_bid || ticker?.bid || cand.lastClose),
              ask: Number(ticker?.quotes?.best_ask || ticker?.ask || cand.lastClose),
              mark: Number(ticker?.mark_price || cand.lastClose),
              nowSec,
              volume24h: Number.isFinite(Number(ticker?.volume ?? ticker?.turnover ?? ticker?.volume_24h ?? cand.volume24h)) ? Number(ticker?.volume ?? ticker?.turnover ?? ticker?.volume_24h ?? cand.volume24h) : null,
            });
            if (!planned.ok) {
              this.plannerStatus = { status: "COMPLETED", activity: planned.reason, lastResult: null };
              recordActivity({ severity: "info", component: "missed-opportunity", symbol: cand.symbol, message: planned.reason, details: { scanTime: new Date().toISOString(), reason: planned.reason } });
              const trail = this.lastTrail.find((t) => t.symbol === cand.symbol);
              if (trail) {
                trail.status = "REJECTED";
                trail.qualification = planned.reason;
                trail.steps.push({ agent: "TradePlanner", decision: "REJECTED", evidence: planned.reason, reason: `Setup rejected: ${planned.reason}`, ts: new Date().toISOString() });
              }
              continue;
            }
            const plan = planned.plan;
            const trailPlan = this.lastTrail.find((t) => t.symbol === cand.symbol);
            if (trailPlan && plan.setup) Object.assign(trailPlan, { setup: plan.setup, entry: plan.entryPrice, stopLoss: plan.stopLoss, takeProfit: plan.takeProfit, netRR: plan.setup.netRR, grossRR: plan.setup.grossRR, qualification: "QUALIFIED" });
            this.plannerStatus = { status: "COMPLETED", activity: "plan created", lastResult: { symbol: plan.symbol, quantity: plan.quantity, leverage: plan.leverage, allocatedMargin: plan.allocatedMargin, notional: plan.notional } };
            recordActivity({ severity: "info", component: "TradePlanner", symbol: plan.symbol, message: "PLAN_CREATED", details: { quantity: plan.quantity, leverage: plan.leverage, stopLoss: plan.stopLoss, takeProfit: plan.takeProfit } });

            const decision = this.risk.approve({
              symbol: plan.symbol,
              productId: plan.productId,
              side: "SHORT",
              leverage: plan.leverage,
              allocatedMargin: plan.allocatedMargin,
              availableBalance: this.availableBalance,
              equity: this.walletEquity || this.availableBalance,
              estimatedRisk: plan.estimatedRisk,
              openPositionCount: this.openPositionCount,
              hasValidSL: true,
              hasValidTP: true,
              spreadBps: 20,
              volume24h: Number(cand.volume24h ?? ticker?.volume ?? 0),
              dataFresh: true,
              productValid: true,
            });
            recordActivity({
              severity: decision.approved ? "info" : "warn",
              component: "risk",
              symbol: plan.symbol,
              message: decision.approved ? "APPROVED" : "REJECTED",
              details: { code: decision.code },
            });
            const riskTrail = this.lastTrail.find((t) => t.symbol === plan.symbol);
            if (riskTrail) {
              riskTrail.risk = decision.approved ? "APPROVED" : "REJECTED";
              riskTrail.status = decision.approved ? "APPROVED" : "REJECTED";
              riskTrail.steps.push({ agent: "risk", decision: decision.approved ? "APPROVED" : "REJECTED", evidence: decision.code || "risk check", reason: decision.approved ? "risk checks passed" : "risk engine rejected the plan", ts: new Date().toISOString() });
            }

            if (decision.approved && this.entriesEnabled && this.state === "RUNNING") {
              if (!this.db.tryAcquirePositionLock("orchestrator")) {
                const trail = this.lastTrail.find((t) => t.symbol === plan.symbol);
                markPositionLockHeld(trail);
                continue;
              }
              const ownedGeneration = this.db.getPositionLock().generation;
              const signalId = String((plan.setup as any)?.signalId || "");
              if (signalId && !this.db.claimSignal(signalId, plan.symbol)) {
                recordActivity({ severity: "info", component: "execution", symbol: plan.symbol, message: "DUPLICATE_SIGNAL", details: { signalId } });
                this.db.releaseIfGeneration(ownedGeneration, "duplicate-signal");
                continue;
              }
              try {
                this.executionInProgress = true;
                const result = await this.execution.executeShort(plan);
                if (result.exposure || result.unresolvedOrders) {
                  this.entriesEnabled = false;
                  this.exposureUncertain = true;
                  this.openPositionCount = Math.max(this.openPositionCount, result.exposure ? 1 : this.openPositionCount);
                  this.lastError = result.error || "UNRESOLVED_ORDERS";
                }
                recordActivity({
                  severity: result.success ? "info" : result.exposure ? "error" : "warn",
                  component: "execution",
                  symbol: plan.symbol,
                  message: result.success ? "POSITION_PROTECTED" : result.exposure ? "PROTECTION_FAILURE_EXPOSURE" : "ORDER_REJECTED",
                  details: {
                    success: result.success,
                    error: result.error,
                    status: result.status,
                    code: result.code,
                    message: result.message,
                    stage: result.stage,
                    exposure: result.exposure,
                    filledQuantity: result.filledQuantity,
                    productId: plan.productId,
                    quantity: plan.quantity,
                    leverage: plan.leverage,
                  },
                });
                break;
              } finally {
                await this.finalizeExecution(ownedGeneration);
              }
            }
            }
            if (this.trap.status === "IDLE") this.trap.note("WAITING", "no candidate qualified for TrapAuditor this cycle", "no SHORT setup reached the trap auditor");
            if (this.plannerStatus.status === "IDLE") this.plannerStatus = { status: "WAITING", activity: "no plan attempted", lastResult: { reason: "no candidate reached the planner" } };
          }
        }

        await new Promise((r) => setTimeout(r, 10000));
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        recordActivity({ severity: "error", component: "orchestrator", message: this.lastError });
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    this.loopPromise = null;
  }

  private entryGateReason(): string | null {
    if (this.entryBlockReason) return this.entryBlockReason;
    if (!this.entriesEnabled) return this.db.isPositionLockHeld() ? "entries disabled because the position lock is held" : "entries are disabled";
    if (this.exposureUncertain) return "exposure is uncertain";
    if (this.openPositionCount >= config.MAX_OPEN_POSITIONS) return "maximum open positions already reached";
    return null;
  }

  async finalizeExecution(ownedGeneration: number): Promise<"released" | "held" | "blocked"> {
    let outcome: "released" | "held" | "blocked" = "blocked";
    try {
      if (this.executionInProgress) this.entriesEnabled = false;
      const exposure = this.positions.hasUnresolvedExposure();
      let liveCount = -1;
      let orderCount = -1;
      try { liveCount = await this.positions.getOpenPositionCount(); } catch { liveCount = -1; }
      try { orderCount = await this.positions.getOpenOrderCount(); } catch { orderCount = -1; }
      if (!exposure && liveCount === 0 && orderCount === 0) {
        const released = this.db.releaseIfGeneration(ownedGeneration, "execution_confirmed_flat");
        outcome = released ? "released" : "held";
        if (!released) {
          this.entriesEnabled = false;
          this.exposureUncertain = true;
        }
      } else {
        this.entriesEnabled = false;
        this.exposureUncertain = true;
        outcome = "blocked";
      }
    } catch {
      this.entriesEnabled = false;
      this.exposureUncertain = true;
      outcome = "blocked";
    } finally {
      this.executionInProgress = false;
    }
    return outcome;
  }

  getStatus() {
    return {
      state: this.state,
      running: this.state === "RUNNING" || this.state === "PAUSED" || this.state === "STARTING",
      tradingEnabled: this.entriesEnabled && this.state === "RUNNING",
      entriesEnabled: this.entriesEnabled,
      exposureUncertain: this.exposureUncertain,
      availableBalance: this.availableBalance,
      walletEquity: this.walletEquity,
      allocatedMargin: this.plannerStatus.lastResult && typeof this.plannerStatus.lastResult === "object" ? (this.plannerStatus.lastResult as any).allocatedMargin ?? null : null,
      positionNotional: this.plannerStatus.lastResult && typeof this.plannerStatus.lastResult === "object" ? (this.plannerStatus.lastResult as any).notional ?? null : null,
      leverage: this.plannerStatus.lastResult && typeof this.plannerStatus.lastResult === "object" ? (this.plannerStatus.lastResult as any).leverage ?? null : null,
      openPositionCount: this.openPositionCount,
      lastError: this.lastError,
      agents: this.agents.map((a) => a.snapshot()),
      pipeline: [{ name: "TradePlanner", role: "execution-pipeline", ...this.plannerStatus }],
      candidateCount: this.lastCandidates.length,
      topCandidate: this.lastCandidates[0] ?? null,
      candidates: this.lastTrail,
      lock: this.db.getPositionLock(),
      scannerProgress: this.scanner.symbolProgress,
      protection: this.protectionStatus,
    };
  }
}
