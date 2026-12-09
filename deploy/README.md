# SHORTLINE Deployment Automation

Manual GitHub Actions deployment. Trading is never activated by these scripts.

## One-time VPS setup (run once as root)

The GitHub Actions workflow delivers `bootstrap.sh` to `/tmp` on every run.  
Before the first deployment, run this once on the VPS as root:

```bash
sudo bash /tmp/bootstrap.sh
```

This creates directories, limited sudoers, and the `shortline-new` systemd unit.  
It does **not** start the service.

Also create the private environment file before the first deploy:

```bash
sudo -u deploy mkdir -p /opt/shortline-new/backend
sudo -u deploy nano /opt/shortline-new/backend/.env
sudo chmod 600 /opt/shortline-new/backend/.env
```

## Trigger deployment

1. https://github.com/abhishekmoore/shortline/actions
2. **Deploy SHORTLINE** → **Run workflow**

## Safety

- Manual trigger only
- Backup failure aborts the deploy
- Old `/opt/shortline` is never modified
- Deploy fails if the old `shortline` service is still active
- No paper mode
- No automatic trading activation
