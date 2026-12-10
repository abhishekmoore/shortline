import bcrypt from "bcryptjs";
import { config } from "./config.js";
import { logger } from "./logger.js";

const sessions = new Map<string, { username: string; expires: number }>();

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

export function createSession(username: string, db: { createSession: (id: string, username: string, expires: number) => void }): string {
  const id = crypto.randomUUID();
  const expires = Date.now() + SESSION_MS;
  sessions.set(id, { username, expires });
  db.createSession(id, username, expires);
  return id;
}

export function getSession(id: string, db?: { getSession: (id: string) => { username: string; expires: number } | null }): { username: string } | null {
  const cached = sessions.get(id);
  if (cached && cached.expires >= Date.now()) return { username: cached.username };
  if (cached) sessions.delete(id);
  if (!db) return null;
  const stored = db.getSession(id);
  if (!stored) return null;
  sessions.set(id, stored);
  return { username: stored.username };
}

export function destroySession(id: string, db?: { destroySession: (id: string) => void }): void {
  sessions.delete(id);
  db?.destroySession(id);
}

export function clearSessionCache(): void {
  sessions.clear();
}

let adminHash: string | null = null;

export async function getAdminHash(): Promise<string> {
  if (!adminHash) {
    adminHash = await hashPassword(config.ADMIN_PASSWORD);
    logger.info("Admin password hashed for session auth");
  }
  return adminHash;
}
