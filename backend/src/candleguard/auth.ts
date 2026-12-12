import crypto from "crypto";

const sessions = new Map<string, { username: string; csrf: string; expires: number }>();

export function login(username: string, password: string): { token: string; csrf: string } | null {
  const expectedUser = process.env.CANDLEGUARD_ADMIN_USERNAME || "";
  const expectedPassword = process.env.CANDLEGUARD_ADMIN_PASSWORD || "";
  if (!expectedUser || !expectedPassword) return null;
  if (username !== expectedUser || password !== expectedPassword) return null;
  const token = crypto.randomUUID();
  const csrf = crypto.randomUUID();
  sessions.set(token, { username, csrf, expires: Date.now() + 12 * 60 * 60 * 1000 });
  return { token, csrf };
}

export function authorize(token: string | undefined, csrf: string | undefined, mutating: boolean): boolean {
  if (!token) return false;
  const session = sessions.get(token);
  if (!session || session.expires < Date.now()) return false;
  if (mutating && session.csrf !== csrf) return false;
  return true;
}
