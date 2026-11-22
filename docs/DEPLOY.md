# Deploying to Google Cloud (free tier)

The app runs all the time on one free **e2-micro** VM. The same process runs the API, the in-app scheduler (21:00 and 04:30 London) and the Time4Tefilla upload page. MariaDB runs on the same VM.

**Security model**
- No public ports. The VM firewall and `ufw` both block everything inbound.
- SSH goes only through Google IAP (`--tunnel-through-iap`), which checks your Google login.
- The admin pages are reached through **Tailscale**, a private, encrypted network of your own devices.
- The app runs as an unprivileged `t4torah` user under a hardened systemd unit. It cannot write to its own code.
- MariaDB listens on `127.0.0.1` only. The API uses a read-only database user.
- Nightly backups go to a private bucket. The VM can add backups there but cannot read or delete them.

**Files**

| File | Runs where | Purpose |
|---|---|---|
| `deploy/gcp-setup.sh` | laptop | Service account, backup bucket, firewall, VM |
| `deploy/setup-server.sh` | VM, as root | Packages, swap, MariaDB, user, code, units, firewall, auto-updates |
| `deploy/env.server.example` | VM | Template for the server `.env` |
| `deploy/mariadb-t4torah.cnf` | VM | MariaDB: localhost only, small memory |
| `deploy/systemd/*` | VM | App service, backup service and timer |
| `deploy/backup-db.sh` | VM | Dump and upload to the backup bucket |
| `deploy/update.sh` | VM, as root | Pull, install, restart |

---

## 1. Budget alert (2 minutes, do this first)

Google Cloud console → **Billing → Budgets & alerts → Create budget**. Set the amount to **£1** with alerts at 50%, 90% and 100%. Staying in the free tier needs all of the following:
- exactly one e2-micro
- region `us-west1`, `us-central1` or `us-east1`
- a **standard** persistent disk of 30 GB or less

Anything else gets billed, and the alert tells you.

## 2. Create the cloud resources (laptop)

Use the same project as the `prod_time4mishna` bucket.

```bash
gcloud auth login
PROJECT=<your-project-id> ./deploy/gcp-setup.sh
```

If no other VM in the project needs SSH open to the internet, also remove Google's default "SSH/RDP from anywhere" rules:

```bash
PROJECT=<your-project-id> DELETE_DEFAULT_SSH=yes ./deploy/gcp-setup.sh
```

Note the backup bucket name it prints. The default is `<project>-t4torah-backups`.

## 3. Prepare the server (VM)

```bash
gcloud compute ssh t4torah-vm --zone=us-central1-a --tunnel-through-iap
# on the VM:
curl -fsSLO https://raw.githubusercontent.com/shalommoise/t4torah-app/master/deploy/setup-server.sh
sudo BRANCH=master bash setup-server.sh
```

> Until this branch is merged into master, replace `master` with `feature/deploy-gcp` in both places.

If you want the calendar export (`/calendar/export`) to run on the server, add `INSTALL_CHROMIUM=yes`. Otherwise keep exporting calendars on your laptop. Chromium is heavy for 1 GB of RAM.

## 4. Database (VM, then laptop)

**On the VM**, create the database and the two users. Generate the passwords with `openssl rand -hex 24`.

```bash
sudo mariadb
```
```sql
CREATE DATABASE time4torah_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- Jobs and scheduler: read + write data, cannot change schema or users.
CREATE USER 't4torah_app'@'127.0.0.1' IDENTIFIED BY '<app-password>';
GRANT SELECT, INSERT, UPDATE, DELETE ON time4torah_db.* TO 't4torah_app'@'127.0.0.1';
-- Public API: read only.
CREATE USER 't4torah_read'@'127.0.0.1' IDENTIFIED BY '<read-password>';
GRANT SELECT ON time4torah_db.* TO 't4torah_read'@'127.0.0.1';
```

The users are scoped to `127.0.0.1`, not `'%'`, so they cannot log in from anywhere else.

**On your laptop**, dump the local database and copy it up:

```bash
mysqldump --single-transaction --routines --no-tablespaces time4torah_db | gzip > t4t.sql.gz
gcloud compute scp t4t.sql.gz t4torah-vm:~ --zone=us-central1-a --tunnel-through-iap
rm t4t.sql.gz
```

**On the VM**, import it:

```bash
# MySQL 8's default collation doesn't exist in MariaDB; swap it on the way in.
zcat ~/t4t.sql.gz | sed 's/utf8mb4_0900_ai_ci/utf8mb4_unicode_ci/g' | sudo mariadb time4torah_db
rm ~/t4t.sql.gz
sudo mariadb time4torah_db -e "SHOW TABLES; SELECT COUNT(*) FROM dates_table;"
```

**Migrations.** If your local database already has everything in `db/migrations`, it came across in the dump and there is nothing to do. Apply any newer migration by hand, as root:

```bash
sudo mariadb time4torah_db < /opt/t4torah-app/db/migrations/00X_name.sql
```

## 5. Secrets (VM)

```bash
sudo nano /opt/t4torah-app/.env          # from deploy/env.server.example
sudo nano /etc/t4torah/backup.env        # BACKUP_BUCKET=<bucket from step 2>
```

- Fill in the two database passwords, the Mailchimp and Castos keys, and a fresh `SENDS_ADMIN_TOKEN` (`openssl rand -hex 32`).
- Leave `SEND_MODE`, `TEFILLA_SEND_MODE` and `SCHEDULER_CASTOS_PODCAST` on their safe values for now.
- **Rotate keys.** If a Mailchimp or Castos key has ever been committed, pasted into a chat or shared, create a new one for the server and revoke the old one.

`.env` is `root:t4torah 640`. The app can read it but not change it, and other users can't read it.

## 6. Start and check (VM)

```bash
sudo systemctl start t4torah
journalctl -u t4torah -f
```

You should see `Server listening on 3000`, the scheduler starting, and `[time4tefilla] upload ready (ffmpeg …)`. Then check:

```bash
curl -s localhost:3000/api/v1/health; echo                 # API answers locally
cd /opt/t4torah-app && sudo -u t4torah npm run sends:preview
```

**Turn the scheduler off on your laptop now.** Set `SCHEDULER_ENABLED=false` in your local `.env`. Two running schedulers means double sends. `send_log` is there as a guard, but don't rely on it.

## 7. Admin access with Tailscale (VM + your devices)

1. Create a free Tailscale account. Install Tailscale on your laptop and phone.
2. In the Tailscale admin console → **DNS**, turn on **MagicDNS** and **HTTPS certificates**.
3. On the VM:

   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up --hostname=t4torah        # open the printed link and log in
   sudo tailscale serve --bg 3000
   tailscale serve status                      # shows the https://t4torah.<tailnet>.ts.net URL
   ```

4. Open `https://t4torah.<tailnet>.ts.net/admin/time4tefilla` from your laptop or phone. Only devices logged in to your Tailscale account can reach it. It is HTTPS end to end, with nothing open on the internet. The admin token is still required on top of that.

To give a colleague access, share the machine from the Tailscale admin console rather than adding a public address.

> **If the website or an app ever needs the API publicly** (e.g. calendar images or `/time4mishna` JSON fetched by time4torah.org), add a **Cloudflare Tunnel** for those routes. It is also free and opens no ports. It needs the domain's DNS on Cloudflare. Keep `/admin` behind Cloudflare Access or Tailscale only.

## 8. Backups (VM)

```bash
sudo systemctl enable --now t4torah-backup.timer
sudo systemctl start t4torah-backup      # run one now
journalctl -u t4torah-backup -n 20       # "Uploaded gs://…/mysql/…"
systemctl list-timers t4torah-backup.timer
```

**Test a restore once.** The VM can't read the bucket, by design, so download from your laptop:

```bash
gcloud storage ls gs://<bucket>/mysql/
gcloud storage cp gs://<bucket>/mysql/<file>.sql.gz .
gcloud compute scp <file>.sql.gz t4torah-vm:~ --zone=us-central1-a --tunnel-through-iap
# on the VM, into a scratch database:
sudo mariadb -e "CREATE DATABASE restore_test"
zcat ~/<file>.sql.gz | sudo mariadb restore_test
sudo mariadb restore_test -e "SELECT COUNT(*) FROM dates_table"
sudo mariadb -e "DROP DATABASE restore_test"; rm ~/<file>.sql.gz
```

Backups older than 30 days are deleted automatically.

## 9. Go live

Do this after one or two evenings in dry-run where the outbox looks right (`ls /var/lib/t4torah/outbox`, `npm run sends:log`). In `/opt/t4torah-app/.env`:

```
SEND_MODE=live
SCHEDULER_CASTOS_PODCAST=live
TEFILLA_SEND_MODE=live
```

Then run `sudo systemctl restart t4torah`. Watch the next 21:00 run with `journalctl -u t4torah --since "20:55"`.

## Day to day

| Task | Command (on the VM) |
|---|---|
| Deploy new code | `sudo bash /opt/t4torah-app/deploy/update.sh` (not near 21:00 or 04:30) |
| Logs | `journalctl -u t4torah -f` / `--since today` |
| Send log | `cd /opt/t4torah-app && sudo -u t4torah npm run sends:log` |
| Run a job by hand | `cd /opt/t4torah-app && sudo -u t4torah npm run <script>` |
| Restart | `sudo systemctl restart t4torah` |
| Memory check | `free -h` (the 2 GB swap absorbs spikes) |

Security updates install automatically. If one needs a reboot, the VM reboots at 03:15 London, between the backup and the morning run, and the app starts again on its own.

## Troubleshooting

- **`Access denied for user 't4torah_app'@'127.0.0.1'`**: `DATABASE_HOST` must be `127.0.0.1`, not `localhost`, to match the user host.
- **Import fails on collation**: rerun the `sed` line from step 4. For `utf8mb3`/`utf8mb4_0900_as_cs` and similar, add another `-e 's/…/utf8mb4_unicode_ci/g'`.
- **Backup upload 403**: check that `BACKUP_BUCKET` matches the bucket name exactly, and that the VM runs as the `t4torah-vm` service account with `cloud-platform` scope (`gcloud compute instances describe t4torah-vm --format='value(serviceAccounts)'`).
- **`EROFS` / permission denied writing a file**: the service can only write to `/var/lib/t4torah` and `calendar/generated`. Point any new output folder there, or add it to `ReadWritePaths` in `deploy/systemd/t4torah.service`.
- **Lost SSH after enabling ufw**: IAP SSH comes from `35.235.240.0/20`, which `setup-server.sh` allows. Use the console's serial port to fix rules if needed.
