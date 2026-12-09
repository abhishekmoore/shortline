# Session and production notes

## Admin sessions
Sessions are currently stored in-memory (`Map` in `auth.ts`). A process restart clears them. For production multi-instance or restart resilience, replace with a database-backed session store or signed HTTP-only cookies with short expiry. Current implementation is acceptable for a single VPS process provided operators re-login after restart.

## Service user
The systemd unit runs as `User=shortline`. Ensure that user owns `/opt/shortline/backend` (or the chosen path), can write to `data/` and log directories, and that `.env` is mode 600 owned by `shortline`.

## Environment loading
`EnvironmentFile=` in the unit injects variables. `config.ts` validates them at startup and exits on failure. No secrets are logged.

## Lockfile
No `package-lock.json` was present in the original tree. Run `npm install` on the target and commit the generated lockfile for reproducible builds.
