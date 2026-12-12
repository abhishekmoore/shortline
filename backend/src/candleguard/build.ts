import fs from "fs";

export interface BuildInfo {
  sha: string;
  builtAt: string | null;
  release: string | null;
}

// Release directories are created by deploy/candleguard-deploy.sh as
// /opt/candleguard/releases/<40-hex-sha>-<YYYYMMDDHHMMSS>. The service runs from
// /opt/candleguard/app/backend (a symlink), so resolving the real path reveals
// exactly which release is running without any change to the deploy script.
export function parseReleasePath(dir: string): BuildInfo {
  const match = /\/releases\/([0-9a-f]{40})-(\d{14})(?:\/|$)/.exec(dir);
  if (!match) return { sha: "unknown", builtAt: null, release: null };
  const [, sha, stamp] = match;
  const builtAt = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:${stamp.slice(12, 14)}Z`;
  return { sha, builtAt, release: `${sha}-${stamp}` };
}

let cached: BuildInfo | null = null;

export function getBuildInfo(): BuildInfo {
  if (!cached) {
    try {
      cached = parseReleasePath(fs.realpathSync(process.cwd()));
    } catch {
      cached = parseReleasePath("");
    }
  }
  return cached;
}
