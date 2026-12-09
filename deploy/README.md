# SHORTLINE Deployment Automation

Manual GitHub Actions deployment. Trading is never activated by these scripts.

## One-time VPS setup (run once as root)

The workflow delivers `bootstrap.sh` to `/tmp`. Before the first deployment:

```bash
sudo bash /tmp/bootstrap.sh
```

Also create the private environment file:

```bash
sudo -u deploy mkdir -p /opt/shortline-new/backend
sudo -u deploy nano /opt/shortline-new/backend/.env
sudo chmod 600 /opt/shortline-new/backend/.env
```

## Trigger

https://github.com/abhishekmoore/shortline/actions → Deploy SHORTLINE → Run workflow

## Safety

- Backup failure aborts with the existing directory untouched
- Previous release is kept until the new service passes health check
- Automatic rollback on restart or health failure
- Old `/opt/shortline` is never modified
- Deploy fails if the old service is active
- No automatic trading activation
