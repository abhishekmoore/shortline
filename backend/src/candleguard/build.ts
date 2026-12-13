import fs from "fs";

export interface BuildInfo {
  sha: string;
  builtAt: string | null;
  release: string | null;
}

const UNKNOWN: BuildInfo = { sha: "unknown", builtAt: null, release: null };

// Release directories are created by deploy/candleguard-deploy.sh as
// <root>/releases/<40-hex-sha>-<YYYYMMDDHHMMSS>. Only a fully resolved (symlink-free) path can be
// parsed; development checkouts and the legacy un-timestamped release directory report "unknown".
export function parseReleasePath(dir: string): BuildInfo {
  const match = /\/releases\/([0-9a-f]{40})-(\d{14})(?:\/|$)/.exec(dir);
  if (!match) return { ...UNKNOWN };
  const [, sha, stamp] = match;
  const builtAt = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:${stamp.slice(12, 14)}Z`;
  return { sha, builtAt, release: `${sha}-${stamp}` };
}

// Resolves symlinks (e.g. /opt/candleguard/app -> releases/<sha>-<stamp>) before parsing so the
// answer describes the directory the code is actually running from, not a link that may have
// been re-pointed since the process started.
export function resolveBuildInfo(dir: string, realpath: (p: string) => string = fs.realpathSync): BuildInfo {
  try {
    return parseReleasePath(realpath(dir));
  } catch {
    return { ...UNKNOWN };
  }
}

let cached: BuildInfo | null = null;

// The result is computed once per process: the running release cannot change without a restart.
export function getBuildInfo(): BuildInfo {
  if (!cached) cached = resolveBuildInfo(process.cwd());
  return cached;
}

// Test hook only.
export function resetBuildInfoCacheForTests() {
  cached = null;
}
