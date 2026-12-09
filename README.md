# SHORTLINE

Production LIVE-ONLY multi-agent futures trading system for Delta Exchange India.

**SHORT positions only. Isolated margin. Max 1 open position. Max 2% initial margin. Default 3x / max 5x leverage. BTCUSD and ETHUSD excluded.**

## Status

Greenfield development. No paper trading mode exists or will exist.

## Stack

- Backend: Node.js + TypeScript + Express
- Frontend: React 19 + Vite + Tailwind
- Database: better-sqlite3 (WAL mode)
- Logging: Pino (structured)
- Validation: Zod

## Quick Start (Development)

```bash
cd backend
cp .env.example .env
# Fill credentials only for authorized live use
npm install
npm run dev
```

Frontend:

```bash
cd frontend
npm install
npm run dev
```

## Critical Rules

- Never log or expose API secrets.
- All production configuration is rejected if incomplete.
- Agents cannot override the risk engine.
- One open SHORT position globally, enforced at database level.
- While a position is open, all seven agents continue scanning.
- STOP stops new entries only; position management continues.

See `docs/OPERATIONS.md` for deployment and recovery.
