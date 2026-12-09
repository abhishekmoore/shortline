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

export function createSession(username: string): string {
  const id = crypto.randomUUID();
  sessions.set(id, { username, expires: Date.now() + 24 * 60 * 60 * 1000 });
  return id;
}

export function getSession(id: string): { username: string } | null {
  const s = sessions.get(id);
  if (!s || s.expires < Date.now()) {
    sessions.delete(id);
    return null;
  }
  return { username: s.username };
}

export function destroySession(id: string): void {
  sessions.delete(id);
}

let adminHash: string | null = null;

export async function getAdminHash(): Promise<string> {
  if (!adminHash) {
    adminHash = await hashPassword(config.ADMIN_PASSWORD);
    logger.info("Admin password hashed for session auth");
  }
  return adminHash;
}
