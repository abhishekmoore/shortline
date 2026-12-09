# SHORTLINE Deployment Automation

Manual GitHub Actions deployment to an existing DigitalOcean Ubuntu VPS.

## Secrets required (already configured)
- `VPS_HOST`
- `VPS_USER` (deploy)
- `VPS_SSH_PRIVATE_KEY`
- `VPS_SSH_PORT`

## One-time bootstrap (run as root on the VPS)
```bash
sudo bash /opt/shortline-new/deploy/bootstrap.sh
```
Creates directories, limited sudoers, and the `shortline-new` systemd unit.  
Does **not** start the service or place orders.

## Trigger deployment
1. Open https://github.com/abhishekmoore/shortline/actions
2. Select **Deploy SHORTLINE**
3. Click **Run workflow**
4. Optionally enter a commit SHA (defaults to current main)

## What the workflow does
- Checks out the selected commit
- SSHs as the deploy user
- Runs `deploy/deploy.sh`
- Preserves `.env` and SQLite data
- Builds backend and frontend
- Restarts `shortline-new`
- Checks `/health`
- **Does not** click START or place any order

## Rollback
On the VPS:
```bash
bash /opt/shortline-new/deploy/rollback.sh
```

## Safety
- Manual trigger only
- No paper mode
- No automatic trading activation
- Old `/opt/shortline` is never deleted by these scripts
