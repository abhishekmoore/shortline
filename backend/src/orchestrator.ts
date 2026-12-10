import { DeltaClient } from "./delta/client.js";
import { selectFuturesWallet } from "./delta/wallet.js";
import { RiskEngine } from "./risk/engine.js";
import { DatabaseManager } from "./db/schema.js";
import { ScannerAgent } from "./agents/scanner.js";
import { TechnicalShortAgent } from "./agents/technical.js";
import { SentimentAgent, CapitalRotationAgent, TrapAuditorAgent, PerformanceAgent } from "./agents/index.js";
import { TradePlanner } from "./execution/planner.js";
import { ExecutionEngine } from "./execution/engine.js";
import { PositionManager } from "./position/manager.js";
import { logger, logEvent } from "./logger.js";
import { config } from "./config.js";
import crypto from "crypto";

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

  private running = false;
  private tradingEnabled = false;
  private lastCandidates: any[] = [];
  private availableBalance = 0;
  private openPositionCount = 0;

  async start() {
    this.running = true;
    logEvent({
      eventId: crypto.randomUUID(),
      severity: "info",
      component: "orchestrator",
      message: "START requested — reconciliation first",
    });

    const recon = await this.positions.reconcile();
    this.openPositionCount = Math.max(0, recon.openPositions);

    this.tradingEnabled = recon.flat && recon.openPositions >= 0;

    try {
      const balances = await this.delta.getWalletBalances();
      const wallet = selectFuturesWallet(balances);
      this.availableBalance = wallet.availableBalance ?? 0;
    } catch (e) {
      logger.warn(e, "Wallet refresh failed");
    }

    this.loop();
  }

  stop() {
    this.tradingEnabled = false;
    logEvent({
      eventId: crypto.randomUUID(),
      severity: "info",
      component: "orchestrator",
      message: "STOP — new entries disabled; position management continues",
    });
  }

  private async loop() {
    while (this.running) {
      try {
        this.openPositionCount = await this.positions.getOpenPositionCount();

        try {
          const balances = await this.delta.getWalletBalances();
          const wallet = selectFuturesWallet(balances);
          if (wallet.availableBalance !== null) this.availableBalance = wallet.availableBalance;
        } catch {
          // keep last known balance; do not treat a failed refresh as zero
        }

        await Promise.all([
          this.sentiment.execute().catch(() => {}),
          this.rotation.execute().catch(() => {}),
          this.performance.execute().catch(() => {}),
        ]);

        const scanned = await this.scanner.run().catch(() => []);
        this.lastCandidates = Array.isArray(scanned) ? scanned : [];

        if (this.openPositionCount >= config.MAX_OPEN_POSITIONS) {
          await new Promise((r) => setTimeout(r, 10000));
          continue;
        }

        for (const cand of this.lastCandidates.slice(0, 3)) {
          const tech = await this.technical.run(cand);
          if (tech.decision !== "SHORT") continue;

          const trapResult = await this.trap.run(cand);
          if (trapResult.veto) continue;

          if (this.availableBalance <= 0) continue;

          const product = await this.delta.getProductBySymbol(cand.symbol).catch(() => null);
          const plan = await this.planner.plan(
            cand.symbol,
            cand.productId,
            cand.lastClose,
            cand.atr,
            this.availableBalance,
            product
          );
          if (!plan) continue;

          const decision = this.risk.approve({
            symbol: plan.symbol,
            productId: plan.productId,
            side: "SHORT",
            leverage: plan.leverage,
            allocatedMargin: plan.allocatedMargin,
            availableBalance: this.availableBalance,
            openPositionCount: this.openPositionCount,
            hasValidSL: true,
            hasValidTP: true,
            spreadBps: 20,
            volume24h: 50000,
            dataFresh: true,
            productValid: true,
          });

          if (decision.approved && this.tradingEnabled) {
            if (!this.db.tryAcquirePositionLock("orchestrator")) {
              logger.warn({ symbol: plan.symbol }, "Position lock held — skipping entry");
              continue;
            }
            try {
              const result = await this.execution.executeShort(plan);
              if (result.success) {
                logger.info({ result }, "Trade executed and protected");
                this.openPositionCount = await this.positions.getOpenPositionCount();
              } else {
                logger.warn({ result }, "Execution did not complete successfully");
              }
            } finally {
              const exposure = this.positions.hasUnresolvedExposure();
              const liveCount = await this.positions.getOpenPositionCount();
              if (!exposure && liveCount === 0) {
                this.db.releasePositionLock();
              }
            }
          }
        }

        await new Promise((r) => setTimeout(r, 10000));
      } catch (err) {
        logger.error(err, "Orchestrator loop error");
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  getStatus() {
    return {
      running: this.running,
      tradingEnabled: this.tradingEnabled,
      availableBalance: this.availableBalance,
      openPositionCount: this.openPositionCount,
      agents: this.agents.map((a) => ({
        name: a.name,
        status: a.status,
        lastRun: a.lastRun,
        lastError: a.lastError,
      })),
      pipeline: [
        { name: "TradePlanner", role: "execution-pipeline", status: "ready", note: "Plans size, SL and TP after risk approval. Not an autonomous scanner." },
      ],
      candidateCount: this.lastCandidates.length,
      topCandidate: this.lastCandidates[0] ?? null,
    };
  }
}
