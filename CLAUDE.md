# CLAUDE.md — running Fonology and keeping it up

Fonology (fonology.co.uk) is a UK phone-repair and accessories shop in Thornliebank, Glasgow. This is the
**only** document in the repo: how the site is run, what to check, what to do when something breaks, and the
rules in the code that must not be broken. If this file and the repo disagree, the repo is right — fix this
file in the same change.

**This repository is public.** Never commit secrets, IP addresses, personal data or customer data. Server
addresses, passwords and keys live in the owner's password manager and in Coolify, never here.

## 0. Start here if you are new (a contributor, or their Claude)

Two people work on this. **Kashir** is the operator: he built the system, holds the server, Coolify, Stripe and
Brevo access, and does anything in sections 2–9 by hand. **Hashir** (and his Claude) changes the code through
GitHub and puts it live with the **Deploy button**. That needs no server access; do not ask for it.

**The system in plain words.** The code lives on GitHub (`FONOLOGY-UK/FONOLOGY`). The live site runs on one rented
Linux server from **netcup** (a German hosting company; the account is Kashir's). On it, **Coolify** (a self-hosted
dashboard like Heroku or Vercel) runs everything as Docker containers. To deploy, Coolify pulls `main` from GitHub,
builds `apps/api/Dockerfile` and `apps/web/Dockerfile`, starts the new container, waits for its health check, and
only then moves traffic to it. If a build or health check fails, the old container keeps serving. Traefik (inside
Coolify) does HTTPS. Postgres and Garage (S3-style file storage) are containers on the same server and cannot be
reached from the internet, so nothing outside the server can run SQL against the live database.

**GitHub never deploys on its own.** Merging to `main` changes nothing on the live site until someone presses Deploy.

| Workflow (`.github/workflows/`) | Runs                         | Does                                                                                                   |
| ------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| `ci.yml` — CI                   | every push and PR            | typecheck, lint, both production images build                                                          |
| `rehearsal.yml`                 | every push to `main` (~25 m) | the real images + Postgres + Garage + TLS on the runner: migrations, jobs, backup drill, go-live-check |
| `deploy.yml` — Deploy           | only when someone presses it | checks, then deploys `main` (API, then web) through Coolify and checks the site answers                |
| `uptime.yml`                    | every 10 minutes             | calls the live site; posts `SITE DOWN` to Discord if it fails                                          |
| `fast-ship.yml` — Fast ship     | CI passing on a PR           | only while repo variable `FAST_SHIP=true`: merges Raja's/Hashir's PR and starts Deploy in fast mode    |

**The normal loop for a change:**

1. Branch off an up-to-date `main` (`git switch main && git pull && git switch -c short-name`). Never push to `main`.
2. Run it locally (section 15) and make the change within the rules in section 11.
3. `pnpm typecheck && pnpm lint`. Touched dependencies, a Dockerfile, `deploy/` or the entrypoint? Build the image
   too (section 11); the rehearsal on `main` will also catch it, but later.
4. Click through what you changed in a browser on localhost. There is **no automated test suite**, on purpose.
5. Push and open a PR; say what changed and how you checked it. CI must be green.
6. Merge it (merge commit, like the history). Then wait for **Production rehearsal** on `main` to go green (~25 min).
7. **Deploy:** GitHub → Actions → Deploy → Run workflow → branch `main`, or `gh workflow run deploy.yml --ref main`
   then `gh run watch`. About 5–10 minutes. Discord `#fonology-alerts` gets "Deployed abc1234 (by you)".
8. Look at the live site yourself: the page you changed, `https://api.fonology.co.uk/health/ready` and
   `https://fonology.co.uk/api/health`. Customer flows need a private window (section 14).

**Fast ship (busy shop days):** `gh variable set FAST_SHIP --body true` makes every non-draft PR from `askkashir` or
`FONOLOGY-UK` merge itself when CI passes and go live without the rehearsal wait (about 7–8 minutes from opening the PR).
Migration PRs are still left for Kashir. Turn it off with `--body false` when the day is over. Its merges start no CI or
rehearsal on `main`, so the next normal Deploy refuses until a normal merge (or a by-hand rehearsal run) has passed.

**When Deploy refuses or fails, it says why.** Not run from `main` / main moved on: run it again from `main`. CI or
rehearsal not passed: wait, or fix the red run. **Migration changes**: the change adds or edits a file in
`db/migrations`, which needs Kashir to deploy it by hand (section 5); tell him the PR and stop. **Pinned**: Kashir
rolled back; ask him. **Deployment failed / site not answering**: the old version usually keeps running; tell Kashir
(he reads the Coolify log) and do not keep re-running it. The run log is public, so it shows states, never logs.

**Only the operator does:** anything on the server; Coolify variables and secrets (including the web build variables
in section 5, which need a rebuild); putting a migration live; rollback; restores; DNS; the Stripe, Brevo, Google and
Backblaze dashboards. If a change needs one of these, say so in the PR.

**Until opening day the live site is also the test site** (Stripe test keys, test data, section 10), so a deploy is
low-risk. After opening, real customers and the till use it: deploy outside shop hours unless it fixes something
broken, and check the till after. Test logins are in the gitignored `TEST-LOGINS.md`: get a copy from Kashir,
never commit it. Stripe test card: `4242 4242 4242 4242`, any future date, any CVC.

## 1. What runs where

| Piece              | What / where                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `apps/web`         | Next.js 15 storefront + admin dashboard + till (`/pos`). Docker image, port 3000.                  |
| `apps/api`         | Express + TypeScript. Only holder of DB and storage credentials. Docker image, port 4000.          |
| `apps/print-agent` | Runs on the shop's till PC (not on the server). Drives the label and receipt printers.             |
| `db/migrations`    | Numbered, additive SQL. Applied by the API image's entrypoint when `MIGRATE_DATABASE_URL` is set.  |
| Server             | netcup VPS (Ubuntu 24.04), managed by **Coolify** (Traefik proxy, Let's Encrypt).                  |
| Coolify resources  | `postgres` (Postgres 17, **Debian image**), `fonology-api`, `fonology-web`, `garage` (S3 storage). |
| Staging only       | `mailpit` (mail catcher) — remove before launch.                                                   |
| Off-server backups | Backblaze B2 bucket `fonology-backups` (database dumps + Garage mirror).                           |
| Alerts             | Discord channel `#fonology-alerts`.                                                                |
| Third parties      | Stripe (online card payments), Brevo (email + SMS), Google (sign-in), GitHub (code, CI, uptime).   |

Public hostnames at launch: `fonology.co.uk` (web), `api.fonology.co.uk`, `product-images.web.fonology.co.uk`
(public photos), `s3.fonology.co.uk` (signed links to private files). Web and API **must** share one registrable
domain: the session cookie is `SameSite=Lax` only when they are same-site.

Postgres, Garage's admin port and Coolify's dashboard are **never** published to the internet.

**The server is shared with another project, so there is more than one Postgres container.** Never pick one by
its image tag — the container running the plain `postgres:17` image belongs to the _other_ project, and a command
aimed at it either fails with "database fonology does not exist" or, worse, hits the wrong data. Find ours by the
database it holds, every time, and never assume the name is the same as last time (Coolify renames containers on
redeploy):

```bash
for c in $(sudo docker ps --format '{{.Names}}'); do
  sudo docker exec "$c" psql -U postgres -Atc "select current_database()" >/dev/null 2>&1 \
    && sudo docker exec "$c" psql -U postgres -Atc "select datname from pg_database where datname = 'fonology'" \
       2>/dev/null | grep -q fonology && echo "fonology Postgres: $c"
done
```

The same applies to the two Garage containers. Before any by-hand `psql` against live data, print the row you are
about to change first and check it is the one you mean.

## 2. Getting in (operator)

- **SSH:** key-only, user `deploy` (passwordless sudo). Root login is key-only and exists for Coolify. Keep the
  private key private; losing it means rebuilding access through the netcup panel.
- **Coolify dashboard** is not public. Open an SSH tunnel and browse to it:
  `ssh -N -L 8000:localhost:8000 deploy@<server>` then `http://localhost:8000`.
- **Coolify API** (through the same tunnel): `http://localhost:8000/api/v1`, bearer token kept in a gitignored
  file on the operator PC. Deploys are **POST** `/deploy?uuid=<app>&force=true` (GET is refused).
- **netcup panels** (customer panel and server panel) hold billing, snapshots and the firewall. Turn on 2FA.
- Secrets that must exist off the server: Coolify's `/data/coolify/source/.env`, the database passwords, the
  Stripe and Brevo keys, the Backblaze key. If the server dies without them, recovery is much harder.

## 3. Alerts and what to do

Everything posts to Discord. A day with **no** message from the nightly backup means the job did not run.

| Message                                                                    | From                | Meaning / first move                                                                                               |
| -------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `ALERT … Website health / API readiness`                                   | server watchdog     | Site or API not answering from the server itself. See "Site is down".                                              |
| `SITE DOWN (seen from outside)`                                            | GitHub uptime check | Reachable check from the internet failed. If the watchdog is silent the whole server is down.                      |
| `ALERT … Disk is N percent full`                                           | server watchdog     | Over 80%. `docker builder prune -af --filter until=72h` (old build cache), then check logs and `docker system df`. |
| `ALERT … memory`, `Containers not running`                                 | server watchdog     | A container died or memory is under 400 MB. `docker ps -a`, `docker logs`, restart in Coolify.                     |
| `ALERT … Certificate … expires in N days`                                  | server watchdog     | Traefik renews at 30 days left. If it did not: DNS wrong, port 80 blocked, or Let's Encrypt limits.                |
| `ALERT … Postgres has N connections`                                       | server watchdog     | Over 80 of 100. Look for a stuck API pool; restart the API.                                                        |
| `Last Garage backup finished N hours ago`                                  | server watchdog     | Nightly photo/ID-document backup did not run. See "Backups".                                                       |
| `BACKUP PROBLEM … Garage to Backblaze`                                     | backup script       | A bucket failed, or Garage looked empty so the script refused to mirror emptiness.                                 |
| `SIMULATED FAILURE`                                                        | backup script       | A test of the alert path (`garage-backup.sh --simulate-failure`). Nothing is wrong.                                |
| Coolify messages (deploy / backup / task failed, disk, server unreachable) | Coolify             | Open Coolify, read the deployment or backup log.                                                                   |
| `RECOVERED …`                                                              | server watchdog     | The problem cleared by itself.                                                                                     |

How it is built (all on the server, run by systemd, root-only secrets in `/etc/fonology/`):

- `fonology-watchdog.timer` → `/usr/local/sbin/fonology-watchdog.sh` every 5 minutes. Settings in
  `/etc/fonology/watchdog.conf` (`WEB_URL`, `API_URL`, `CERT_HOSTS`) — **edit them at the domain cutover**.
  Self-test: `WATCHDOG_FORCE_DISK_PCT=99 /usr/local/sbin/fonology-watchdog.sh`, then run it again to see RECOVERED.
- `garage-backup.timer` → `/usr/local/sbin/garage-backup.sh` daily ~03:45 (server time, Europe/London).
- `.github/workflows/uptime.yml` calls the live site every 10 minutes from GitHub. Repo variables
  `UPTIME_WEB_URL` and `UPTIME_API_URL` and secret `DISCORD_WEBHOOK_URL` — **update the two variables at cutover**.
  Scheduled workflows only run from `main`.
- Coolify sends its own Discord alerts (Notifications → Discord). Coolify's nightly self-update is **off**; update
  it by hand after reading its release notes, never on a trading day.

## 4. Routine maintenance

**Daily (30 seconds):** the "Garage backup OK" message arrived; no red alerts.

**Weekly:**

- Coolify → each resource healthy; `apt list --upgradable` on the server (security updates install themselves;
  `/var/run/reboot-required` means schedule a reboot out of hours — the watchdog tells you).
- Skim `docker logs --since 7d` for the API and web for repeated errors.
- Disk: `df -h /` and `docker system df`. Prune old build cache if over 60%.
- Admin → Logs and Reports look sane (no negative drawer, no stuck print jobs).

**Monthly:**

- **Restore drill** (section 6). A backup you have not restored is a hope, not a backup.
- Review who has access: Coolify users and API tokens, GitHub collaborators, Stripe and Brevo team members,
  admin staff accounts. Delete anything unused.
- Check certificate dates for every hostname and that fail2ban is running.
- Update Node/OS images only after reading advisories; run `pnpm audit --prod`.

**Before every deploy:** is a migration involved (section 5)? Is it a trading hour? Is a backup less than a day
old? After: `scripts/go-live-check.mjs` against the live URLs (`WEB_URL`, `API_URL`, `STORAGE_URL`, `S3_URL`).
It also trips the staff-login rate limit for the machine running it on purpose — run it last.

## 5. Deploying and rolling back

Coolify builds each Dockerfile (repo root as build context) from the `main` branch via a read-only deploy key.
Auto-deploy is **off**. A normal deploy is the **Deploy** workflow (section 0). The operator deploys by hand for a
migration, a rollback, a changed variable, or when the button is broken:

1. Merge to `main` (CI must be green: typecheck, lint, both images build).
2. Deploy `fonology-api` first, then `fonology-web` (Coolify, or the API call above).
3. Check `/health/ready` on the API, `/api/health` on web, then click the shop pages.

**Migrations:** they must land **before** the API that calls them runs. Do not use Coolify's pre/post-deploy
commands. Instead set `MIGRATE_DATABASE_URL` (superuser URL ending in `/fonology`) and `FONOLOGY_API_DB_PASSWORD`
on the API for that one deploy; the entrypoint migrates, and a failed migration stops the new container so the
old one keeps serving. Then **delete both variables and redeploy** so the running API holds no superuser
credentials. Migrations are additive-only, so the previous API runs fine on the newer schema.

**How the Deploy button reaches the server:** GitHub SSHes in as user `ghdeploy`, whose one key (repo secret
`DEPLOY_SSH_KEY`; `DEPLOY_HOST` and the pinned `DEPLOY_KNOWN_HOSTS` beside it) is restricted in
`/var/lib/ghdeploy/.ssh/authorized_keys` to the forced command `/usr/local/sbin/fonology-gh-deploy` (`status` or
`deploy <sha>`; source in `deploy/server/`). No shell, no port forwarding. The script calls Coolify's API on
localhost with the Coolify token `github-deploy` (read + deploy only) from `/etc/ghdeploy/deploy.env`
(root:ghdeploy 0640, read, not sourced — tokens contain `|`). **Turn it off:** empty that `authorized_keys`, or
delete the token in Coolify → Keys & Tokens. Changing the script: edit `deploy/server/`, then
`install -m 0755` it to `/usr/local/sbin/`.

**Rollback:** set the application's git commit to the last good sha (Coolify → application → commit, or
`PATCH /applications/<uuid>` with `git_commit_sha`) and deploy. A bad **data** change is a restore, not a rollback.

**Web build variables** are baked in at build time and must be marked "Build Variable" in Coolify:
`NEXT_PUBLIC_API_BASE_URL`, `STORAGE_PUBLIC_URL`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`. Changing one needs a
**rebuild**, not a restart. The `noindex` header is on for any build whose API host is not on `fonology.co.uk`.

**Coolify quirks that cost time:** the web health probe needs host `127.0.0.1`; Garage's compose app needs
"preserve repository" and "connect to predefined network" on; app memory limits are set in Coolify (compose apps
take them from the compose file); a Docker-image app needs a custom network alias to be reachable by a stable name.

## 6. Backups and restore

| What                                                | How                                                                                   | Where / how long                                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Postgres `fonology`                                 | Coolify scheduled backup, daily 02:00 UTC                                             | Backblaze, 30 kept; 3 on the server                                                      |
| Garage buckets (photos, ID documents, buy-in forms) | `garage-backup.sh` nightly, `rclone sync`                                             | Backblaze `garage/<bucket>`; deletions mirrored, deleted files kept 30 days then removed |
| Coolify's own configuration                         | `coolify-config-backup.sh` nightly 03:55: Coolify's database + `/data/coolify/source` | Backblaze `coolify/`, 30 days; the archive holds secrets, keep a copy of `.env` too      |

The B2 bucket has encryption on and a 30-day clean-up rule for `garage/`. Purged ID documents must not live in
backups forever — that is why deletions are mirrored.

**Restore the database** (practise on a scratch database first):

```bash
# 1. fetch the newest dump from Backblaze (Coolify → postgres → Backups → download, or the B2 console)
# 2. restore into a scratch database and compare
docker cp dump.dmp <postgres-container>:/tmp/dump.dmp
docker exec <postgres-container> psql -U postgres -c "create database scratch"
docker exec <postgres-container> pg_restore -U postgres -d scratch --no-owner /tmp/dump.dmp
# compare counts of sales, sale_payments, orders, jobs, products against fonology, then drop scratch
# 3. real disaster: stop the API, drop and recreate fonology, pg_restore into it, run the migrations
#    (MIGRATE_DATABASE_URL deploy) so roles exist, start the API
```

**Restore photos/documents:** run rclone in a container on the Docker network with the credentials file:
`docker run --rm --network coolify --env-file /etc/fonology/rclone.env rclone/rclone:1.68 copy b2:fonology-backups/garage/product-images garage:product-images`
(repeat for `id-documents`, `buy-in-forms`).

**Whole server lost:** order a new VPS, harden it (section 8), install Coolify, restore `/data/coolify/source/.env`,
recreate the four resources, apply env vars (section 7), migrate, restore the database and Garage, repoint DNS.

## 7. Configuration reference

Never print or commit values. Generate secrets with `openssl rand -hex 32` (`-hex 16` for passwords).

**API (runtime):**

| Variable                                                                                                                                          | Notes                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ENV=production`, `DATABASE_URL`                                                                                                              | `postgres://fonology_api:<pw>@<postgres-host>:5432/fonology`                                                                                    |
| `CORS_ORIGINS`, `WEB_APP_URL`, `API_PUBLIC_URL`                                                                                                   | `https://fonology.co.uk`, `https://api.fonology.co.uk`                                                                                          |
| `TRUST_PROXY_HOPS`                                                                                                                                | `1` behind Traefik alone, `2` if Cloudflare is also in front. Wrong value = forgeable rate limits.                                              |
| `S3_ENDPOINT=http://garage:3900`, `S3_ACCESS_KEY_ID` (`GK` + 24 hex), `S3_SECRET_ACCESS_KEY` (64 hex), `S3_PUBLIC_ENDPOINT`, `STORAGE_PUBLIC_URL` | You generate the key; `storage-setup` imports it into Garage.                                                                                   |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`                                                                                                      | Live keys only in Coolify. A test key in production refuses to boot unless `ALLOW_TEST_WRITES=true`; a live key outside production never boots. |
| `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `SMS_MODE`                                                                                                 | `log` = texts recorded, not sent; `brevo` = real texts (needs credits). Do not set `SMTP_URL` in production.                                    |
| `GOOGLE_CLIENT_ID` / `_SECRET`                                                                                                                    | Optional. Redirect URI `https://api.<domain>/auth/google/callback`.                                                                             |
| `INTERNAL_PROXY_SECRET`                                                                                                                           | Only when web and API are cross-site (staging on sslip.io). Same value on both.                                                                 |
| `ALLOW_TEST_WRITES`                                                                                                                               | **Pre-launch only. Remove on opening day** (and disable the test accounts).                                                                     |
| `MIGRATE_DATABASE_URL`, `FONOLOGY_API_DB_PASSWORD`                                                                                                | One deploy only, then delete (section 5).                                                                                                       |

An empty variable counts as unset. Garage needs `GARAGE_RPC_SECRET`, `GARAGE_ADMIN_TOKEN`, `GARAGE_METRICS_TOKEN`.

**One-off commands** (in the API container): `node dist/scripts/storage-setup.js` (needs `GARAGE_ADMIN_URL=http://garage:3903`
and `GARAGE_ADMIN_TOKEN` for that run; creates the buckets and imports the key), `node dist/scripts/setup-shop.js`
(`--dry-run` first; applies `deploy/shop-setup.json` once to an empty database and prints the owner's one-time
password once). **Scheduled tasks** on the API (Coolify): `purge-documents` 03:00, `purge-print-jobs` 03:10,
`purge-sms-log` 03:20, `purge-housekeeping` 03:30 (`node dist/scripts/<name>.js`).

## 8. Security posture

- **Firewall has two layers and two address families.** `ufw` allows 22/80/443. Docker bypasses `ufw`, so
  `/usr/local/sbin/docker-user-fw.sh` (systemd `docker-user-fw`) puts the rule in the `DOCKER-USER` chain for
  **both `iptables` and `ip6tables`**: only 80/443 reach containers from the public interface. Never publish a
  port you do not mean to. After any firewall change, probe the IPv4 **and** IPv6 address from outside — an
  IPv6 gap once exposed the Coolify login.
- **Mail pass-through (2026-10-14):** `ufw` also allows 993 and 995, served by `mail-forward@993/995.service` (socat to
  `mail.fonology.co.uk` on the TMD host) so mail apps still set to `fonology.co.uk` can read mail. Sending (465/587) cannot be
  forwarded: the VPS provider blocks outbound SMTP. Those apps must use `mail.fonology.co.uk` for outgoing mail.
- **SSH:** keys only, `MaxAuthTries 3`, no X11. fail2ban on. Keep a second SSH session open while changing SSH.
- **Coolify:** registration off, dashboard private, **2FA on the admin**, auto-update off, delete unused API tokens.
- **Postgres:** scram-sha-256, `fonology_api` has no DDL, row-level security forced on all tables, the API role
  has statement/lock/idle-in-transaction timeouts. Postgres image must be `postgres:17` (Debian), **not alpine**
  — alpine sorts text by raw bytes and every `ORDER BY name` changes.
- **Files:** only `product-images` is public; `id-documents` and `buy-in-forms` are reached through 60-second signed links.
- **Auth:** the API's own sessions (argon2id, httpOnly `fnl_session` cookie, 30-day sliding), PIN lock at the till
  with an idle auto-lock; a locked session cannot write — including from the storefront in the same browser.
- **Rotate before production:** the Backblaze key must become a key limited to the one bucket; rotate the Coolify
  API token; remove staging webhooks and test keys. Treat any secret that appeared in chat or a screenshot as leaked.
- **The repo is public** and `deploy/shop-setup.json` holds owner details: decide on private, and turn on branch protection.

## 9. When something breaks

**Site is down.** (1) Is it the whole server? `ssh` in; if not, check netcup status and the panel. (2) `docker ps -a`
— anything exited? Restart it in Coolify. (3) `docker logs --tail 100 <container>`. (4) Disk full? `df -h /`.
(5) Traefik: `docker logs coolify-proxy`. (6) Recent deploy? Roll back (section 5). The till works for cash sales
only while the API is up — tell the shop to note sales on paper and enter them after.

**API unhealthy / 502.** `/health/ready` reaches the database; if it fails, check the Postgres container and
connections, then restart the API. A boot loop with `[config] Missing or invalid environment variable(s)` means a
bad Coolify variable.

**Card payments fail.** Check Stripe's webhook endpoint in the dashboard, that `STRIPE_WEBHOOK_SECRET` matches that
endpoint, that the API log shows `[webhook] … marked paid`, and the web build used the right publishable key.
Orders are created first and priced by the server; a paid order that is not marked paid means the webhook did not arrive.

**Emails or texts not arriving.** API log lines `[email] …`. Brevo needs a verified sender domain (SPF/DKIM); do not
touch the MX record — the business mailbox lives there.

**Server compromised / secret leaked.** Rotate in this order: Stripe keys and webhook secret, database passwords
(update `DATABASE_URL`, restart), S3 and Garage secrets, Backblaze key, Coolify token, SSH key, GitHub secrets;
revoke all `auth_sessions` (`update auth_sessions set revoked_at = now()`); review `docker ps` for unknown containers
and `/root/.ssh/authorized_keys`. If unsure, rebuild the server from backups.

## 10. Going live (still to do)

**Done 2026-10-11:** the domain cutover. `fonology.co.uk` (www redirects to it), `api.`, `s3.` and `product-images.web.` are
A records to the VPS (TTL 300); the old `mail` CNAME became an A record to the hosting IP so mail clients keep working;
MX, SPF, DKIM and the `_caldav`/`_carddav` records were left alone. The zone is edited in the TMDHosting cPanel Zone Editor
(nameservers `ns1/ns2.uk22.tmd.cloud`). Coolify domains, API/web variables, the web rebuild, `watchdog.conf`, the uptime
variables and the Stripe (test) webhook all use the real hostnames. Staff webmail: `fonology.co.uk/webmail` redirects (next.config.mjs) to `https://mail.fonology.co.uk:2096/` on the TMD host; mail itself never moved. Garage domains need explicit ports in Coolify
(`product-images.web...:3902`, `s3...:3900`) or Traefik logs "port is missing". `scripts/go-live-check.mjs`: 55 pass.
**Still on test mode:** Stripe test keys, `ALLOW_TEST_WRITES`, Mailpit (no longer used by the API), staging data, and the site is indexable.

Still to do:

1. **Brevo (done 2026-10-11):** `fonology.co.uk` is authenticated (code, DKIM x2, DMARC `p=none`, branded `send` CNAMEs), sender `orders@fonology.co.uk` (a cPanel forwarder to the shop Gmail, no mailbox), API key in Coolify. Brevo's **Authorised IPs** list must contain the VPS's IPv4 address (the API connects over IPv4; a call over IPv6 is refused). Free plan: 300 emails/day, no SMS credits (`SMS_MODE=log`). Later: move DMARC to `p=quarantine` once reports look clean.
2. **Wipe staging:** stop the API, drop and recreate `fonology`, redeploy with `MIGRATE_DATABASE_URL` (fresh schema),
   delete test photos or recreate the Garage volumes and re-run `storage-setup`, run `setup-shop`.
3. **Remove staging bits:** Mailpit, `SMTP_URL`, `ALLOW_TEST_WRITES`, the test Stripe keys and the staging Stripe webhook.
4. **Live settings:** live Stripe keys + live webhook (`/webhooks/stripe`, events `payment_intent.succeeded`,
   `refund.updated`), Brevo key and sender, `SMS_MODE=brevo` when credits are bought, real hostnames in all variables,
   **rebuild web** (build variables changed).
5. **Update (done for the domain):** after any hostname change redo `/etc/fonology/watchdog.conf`, `UPTIME_*` variables and the Stripe webhook URL.
6. **Prove it:** `scripts/go-live-check.mjs`, a real test order, a test refund, a day close, a restore drill, and the
   printer checks on the till PC (section 12).
7. **Opening day:** remove `ALLOW_TEST_WRITES`, disable the test accounts (`*@fonology.test`), confirm the Content
   Security Policy has run clean for a week and switch it from report-only to enforcing in `next.config.mjs`.

`scripts/rehearsal.mjs` (`pnpm rehearsal:up | rehearsal:test | rehearsal:down`) runs the real production images with
official Postgres, Garage and a TLS proxy locally. Use it after touching a Dockerfile, `deploy/`, the entrypoint,
a migration or a server-side job. It needs ports 80/443 free and Stripe **test** keys (`REHEARSAL_STRIPE_*`).

## 11. Code rules that must not be broken

- **No component calls `fetch()`.** Component → `src/lib/data/hooks` → `DataAdapter` → `http.adapter.ts` → API. Every
  response is parsed by a Zod schema in `apps/web/src/lib/data/types/`; change the schema in the same commit as the endpoint.
- **All money is integer pence; the server computes every figure.** The till and checkout send ids and quantities.
- **Staff attribution and the shop come from the session, never the request body** (`lib/shopScope.ts`).
- **References come only from `issue_shop_reference()`** (`F01-JOB-061026001`: shop, prefix, shop-day DDMMYY, counter).
  Never generate one in app code; never sort by reference — sort by `created_at`.
- **No VAT anywhere** (not VAT registered). **Customers never see stock counts, cost or margin.** Cost fields go out
  only through `hideCosts()` for staff without `costs.view`. `shop_settings` is the single source of shop facts.
- Permissions in the web app only control what renders; real checks are in the API and `staff_can()`. Never trust `staff.role`.
- **Money-out rules** (refunds and trade-in payouts), enforced in the API before any money moves: a refund can never exceed what is left on the sale or order (checked before Stripe is called); money goes back the way it came (a sale's refund per method is capped at what was paid by that method, an online order paid through Stripe is refunded to Stripe); a cash refund or cash payout must not take the drawer below zero; a payout cannot exceed the accepted offer. The last three are exceptions an authorised person (`returns.override`) can approve with the admin override box, and the exception is written into the refund reason or payout note. Online-order refunds email the customer; the order list shows Refunded / Part refunded.
- **Petty cash is its own pot** (0121, `lib/pettyCash.ts`), not part of the drawer, from `shop_settings.petty_cash_separate_from` on: a day opens with what the week's last day close counted in the tin (or the week's entries), every Monday starts again at £0, a Petty Cash Out can't exceed what the tin holds, and no petty entry is taken once today is closed. The day close counts the tin separately (blind, like the drawer) and stores its own figures; the End Day print shows it as its own section.
- **Barcodes and Goods in** (0122, 0123): a product or variation has one main barcode (`barcode` column, the one labels print) plus any number of extras (`product_barcodes`); one barcode belongs to one thing per shop, enforced by triggers. Shop-generated barcodes stay 13 digits starting `29` (GS1 in-store range) and shelf labels print FONOLOGY above the bars. Goods in (`record_goods_in_v2`) receives stock per product line, registers a barcode nothing had on the product it turns out to be, and puts an unknown one in the "to link" list (`goods_in_barcodes`) whose stock is received only when linked (`link_goods_in_barcode`). Admin → Barcode register is the audit report. A quick Goods in product is till-only (unlinked from the master list). Since 0124 a Goods in line can register several new barcodes at once, and a quick Goods in phone (Mobiles or under) asks for one IMEI per handset and becomes one variation per IMEI. The printed End Day summary has a CASH DRAWER section from the same calculation as the day close (`lib/cashDrawer.ts`).
- **Card machines per shop** (0130): `shops.has_card_machine_2` (on for Thornliebank, off for Erskine F02). A shop without it shows only Card 1 at the till, in settings, in the refund "Refund to" list and in the report filters; `card_limit_breach()` refuses `pos2` there (so every sale and job payment path is covered) and the refund route refuses it too. The `tender_method` enum keeps `pos2`. The migration rewrote Erskine's past Card 2 sales, job payments and refunds to Card 1 (so they count toward Card 1's limits) after copying the old values to `card_machine_rewrite_0130` — to undo, copy them back from that table.
- **Card machines at End of Day** (0132, `lib/cardMachines.ts`, `day_close_card_machines`): the close needs a figure for every machine the shop has. Expected = today's sales + repair payments on that machine − card refunds, and is shown to staff on purpose (cash and petty cash stay blind). The server recalculates it: a changed expected figure refuses the close (409), and so does a difference with no reason (400). It must match the payments report, except that a card refund of an online order comes off here and not there. Closes from before 0132 show "Not recorded". All shops cannot close a day. The printed End Day summary shows the same figures (CARD MACHINE CHECK, see the next rule).
- **End Day print** (Dec 2026, no migration, `lib/dayReport.ts`): the server decides what the paper says and in what order, and sends it as finished `lines`; the agent (0.2.0 or newer) prints them under its own heading. A later change to the layout is then a normal release, with no visit to the till PCs. Order: Combined Payment Totals, Sales Summary, Repair Summary, Petty Cash, Cash Drawer, Refunds by payment method, Card Machine Check, online orders not shipped. Keep sending the separate figures too: an agent older than 0.2.0 ignores `lines` and prints its old layout from them. Lines are at most 42 characters. The refund rows are the ones the drawer and the machine check use, so they must agree; a refund made through Stripe prints as "Online card refund". My Day and the print both read `lib/todayReport.ts`, which leaves the £0 payment of a free sale out of the payment counts.
- **Sold items and Repairs on the Overview** (Dec 2026, no migration, `lib/soldItems.ts`): the pop-up has its own dates. Its shop total and repair total come from the `transactions` view, the same source as the Overview chart, so they must always agree. Item lines are everything sold, before refunds; Delivery, Discounts and Refunds are each their own line (refunds by the refund's date, under the shop that sold the items). Needs `analytics.view`. Cost and profit go out only through `hideCosts()`, and the web app leaves the columns out without `costs.view`; a line whose cost was never filled in says "Cost missing" / "Not known", never a profit worked out from £0. The Details buttons read `lib/reportDetails.ts` (`/reports/counter-sales/:id` needs `payments.view`, `/reports/repairs/:jobId` needs `analytics.view`).
- **Supplier filter and Stock Take** (Dec 2026, no migration): the supplier choice in Inventory stays on across every tab. "Is this product from supplier X?" is one rule with two copies that must match: `apps/web/src/lib/supplier-filter.ts` (the screen) and `apps/api/src/lib/stockTake.ts` (the sheet): the product's own supplier, or any variation's. The Stock Take button (`GET /admin/inventory/stock-take`, `inventory.manage`, open to PIN sessions) makes an A4 PDF for one shop, never All shops, following the category and supplier but not the tab or the search. It only reads; it never changes a count. Barcode lines come from `lib/barcodeBars.ts`; a code too long to scan prints as digits only.
- **The Overview heat map** is always this week, Monday to today in shop time, whatever dates the page is on (`mondayOf(shopToday())`).
- **£0 sales** (Dec 2026): a discount may bring a sale to nothing. The till sends no payments, the server stores one £0 cash payment, and receipts and lists leave £0 payments out ("Nothing to pay"). A sale with money owed and no payments is refused (409). The till never sends a £0 payment itself.
- **Past sales** (Jan 2027, no migration, `lib/pastSales.ts`): the till tab for printing an old receipt again. `GET /pos/past-sales` needs only `pos.operate`, the same as printing a sale receipt, and works in a PIN session. So it lists single sales at the caller's own shop with what is on the paper, and must never carry a cost, a profit or a total for a day (that is `analytics.view`); refunds are listed only with `returns.manage`, which their receipt needs. Every word searched must be on the receipt (number, item, staff name, amount), in any order. My day stays today only. Counter Sales → Details has the same Print receipt button; it prints at the shop chosen at the top, so it is not offered on All shops.
- **Job receipts** (Jan 2027, no migration, `lib/jobReceipt.ts`): Print receipt on the job sheet at every stage (board and archive, till and admin) and after a repair payment. It needs `jobs.manage`. **It is made so the till PCs never need a visit:** an installed agent prints only the layouts it was built with, so `job_receipt` is stored and sent as a `sale_receipt` with `document: 'job'` in its payload, and the job's details are laid out inside that layout (see `LINE_BREAK`). Before changing its wording or `SaleReceiptPayload`, print it through the oldest agent in use (0.1.0, 42 columns) as well as the newest (48). `GET /shop` gives agents no returns window, because they print it as a promise on every sale receipt, a repair's included; the returns sentence is put in the small print instead (`paperWording`).
- **Categories** (0125) nest to any depth. Anything that asks "is this under Vape / Mobiles?" must walk every ancestor (`category_is_under()` in SQL, `lib/category-tree.ts` in the web app): checking one parent would list a nested vape online. What the website can see is decided in one place, the `online_copies` view, which excludes `categories_hidden_online` (Show on Website off, and Vape always). Never copy that switch onto `in_store_only`. The till's folders are the category tree; `product_folders` is unused and stays in the database.
- **Promotions** (0126) are till-only. A tier is a total ("2 for £10"); its per-item rate applies from that quantity until a bigger tier takes over, so with 2 for £10 and 4 for £16, 3 cost £15 and 5 cost £20. One rule, two copies that must match: `apps/api/src/lib/promoPricing.ts` (charges) and `apps/web/src/lib/promo-pricing.ts` (the ticket on screen); a difference makes the payments not add up and the sale is refused. A deal that doesn't divide evenly becomes two sale lines of whole-pence prices. Mix & Match counts everything the offer covers together. A product deal beats a category deal, a nearer category a further one, the newest wins a tie, and offers never stack.
- **Variations** are entered line by line (`addVariationRows`): each line is one value of a single option, so the combination code in `lib/variations.ts` still stores them. The matrix UI is archived on the branch `archive/variation-matrix`, unmerged, to bring back if the client asks.
- **Cost** (0128): a receipt with a unit cost sets the weighted average of what is on the shelf and what came in. A cost typed on the product form overrides it. Edit forms (product form, variation row and pop-up) send the stock and cost they opened with (`stockQtyWas`, `costPriceWas`; `apps/api/src/lib/stockEdits.ts`): an untouched box moves nothing, and a changed count is refused if a sale or delivery moved stock while the form was open — saving used to undo it. Keep sending both from any new edit screen. **Scheduled Petty Cash In** is a future-dated `cash_entries` row: nothing runs on the day, and because a day's petty cash is calculated from £0 on Monday, an entry dated on a Monday lands after the reset. Do not add a job for this; that is what would make the order matter.
- **Scanning into the product form**: while Add / Edit product is open, a scan goes into the focused barcode box, or else the first empty one (`data-scan-target`, `lib/scanner/use-scan-into-boxes.ts`), and its Enter never saves the form. Scan timing uses each key's own timestamp, so a busy page cannot stretch a scan into "typing".
- **Master list adds** (0129): a copy takes its cost (and each variation's) from the first shop that stocked it; stock starts at 0. It also takes the supplier (from the first shop that has one) and the extra barcodes, leaving out any barcode the shop already uses; IMEIs and buy-in forms are never copied (`copyMasterWithCost`). Ticking two or more products in the pop-up adds them with no edit screen (`POST /admin/master/copy-many`), live for sale, flagged `products.needs_review`; they sit in Inventory > Unreviewed, out of All/Low/Out, until the row's tick button (`PATCH /admin/products/:id/reviewed`) clears the flag. One tick opens the edit pop-up: the copy is flagged until that pop-up is saved, and closing it unsaved removes the copy again (`DELETE /admin/products/:id/unsaved-copy`). Choosing a category in the pop-up (it includes everything under it) lists up to 1,000 at a time, the ones the shop lacks first, with Select all. Unreviewed has tick boxes and **Move to Inventory** (`POST /admin/products/reviewed-many`). Searching under All also finds Unreviewed items, marked with a chip; without a search All leaves them out.
- **Matching barcodes** (Dec 2026, no migration): Admin → Matching barcodes (`GET /admin/master/barcode-matches`, read-only) lists every manufacturer barcode that two or more shops hold; ticking rows and pressing Join (`POST …/join`) puts those products on one master, so the website shows one listing (each shop keeps its own price and stock). Shop-made barcodes (13 digits starting `29`) are never matched. A group is skipped, with a reason, if one shop holds two of the products or the two masters already have different copies in the same shop. Nothing joins by itself.
- **All shops is editable** (Dec 2026, no migration): in the All shops view every change from the web app first opens a pick-and-confirm pop-up (`shop-confirm.store.ts`, `askWhichShop()` in `http.adapter.ts`) naming the shop it will be made in, then sends `?shop=<chosen>`; the same shop is reused for 10 seconds. The API still refuses any write that names `shop=all`, and `canWrite()` (`lib/shopScope.ts`) refuses an owner's change to a row from a different shop than the one named (promotions are exempt: one promotion can run in several shops). Never add a write path that trusts the pop-up alone.
- **Repair discounts** (0133, `job_discounts`, `lib/jobPayments.ts`): anyone who can take a repair payment can give a discount of any size at the till, with the payment or alone. What a job owes = price - discounts - payments, worked out in one place (`lib/jobPayments.ts`); never work it out again on a screen. The till sends what it showed as owed and the API refuses (409) if that has changed, so two tills cannot settle one job twice. The discount keeps the staff name and time and is never a payment: it touches no drawer or card machine figure, and a cancel refunds only money taken. Device labels and texts still show the quoted price.
- **Linked repair prices** (0134, `lib/repairPriceLinks.ts`): in Device Models a repair price is either typed or linked to an Inventory product (or one variation), and then the product's selling price **is** the whole repair price, fitting included. `linked_selling_price()` is the one rule and `repair_price()` uses it everywhere (website, bookings, new jobs): the highest price among the shops' copies on the same master; retired copies count only when every copy is retired; if there is no price, the last stored one is used. A booking keeps the price it was given. The server ignores a price sent with a link. Edit pop-ups in Inventory warn through `RepairPriceNote`; a new screen that edits a selling price needs it too.
- **Inventory rows per page** (0134, `staff.inventory_page_size`: 10, 25, 50, 100, 0 = All, null = never chosen) belongs to the person, not the PC, and is saved through `POST /staff/me/inventory-page-size`. With All, thousands of rows are on the page: keep `BodyRow` memoised and the columns stable (`data-table.tsx`, `inventory-view.tsx`) or typing in the search box gets slow.
- **Job parts** (0127) can be a variation, or a misc part with no product and no stock movement; a misc part with no cost waits in Missing costs. A fitted part can be removed (0131, `remove_job_part`) until the job is Collected, Posted Back or Cancelled: stock goes back once, minus anything a refund already restocked, and `job_part_removals` keeps who removed it.
- **What each person can do**: the Staff page's edit pop-up has a tick box per permission (`PERMISSION_GROUPS`), saved by `PUT /admin/staff/:id` (`permissions`, the complete new set). Only an admin may change them and never their own; new staff still start with the database's default set, which has no promotions or refunds. It applies from the person's next request. A new permission needs a line in `PERMISSION_GROUPS` too, or nobody can tick it.
- **Compulsory PIN**: a staff account with no PIN gets a full-screen “Set your PIN” in admin and the till (`components/shared/pin-setup.tsx`), and the API refuses its every write except setting the PIN, signing in or out and the lock routes (`blockWritesUntilPinSet`). This covers existing accounts, not only new ones.
- **PIN sessions**: everything under `/admin` is refused except the lists in `middleware/auth.ts`. When the till gets a new module, add its routes there (each route still checks its own permission). The till's other days of cash are closed to everyone without `reports.view`, in the API.
- **No sideways scrolling in admin or the till.** The shop PCs have a mouse only, so nothing may sit out of reach to the right. Tables fit their width and wrap (`DataTable`, the variant tables use `table-fixed`), tab rows wrap. Check at 1280 and 1024 wide. Where something truly cannot fit, it gets a visible horizontal scrollbar; never a hidden one.
- `/shop/[slug]` is `revalidate = 0` on purpose (vapes must stop being purchasable the instant a product moves category).
- `any` is banned by lint. Use `createRouter()` for new API routers. Arrays written to `jsonb` need `JSON.stringify`.
- `storefront.css` is the client-approved design, copied verbatim: new rules go in `storefront-extend.css`.
- There is **no automated test suite** (deleted on purpose). Checks are `pnpm typecheck`, `pnpm lint`, the images
  building, and clicking the flow in a browser. After touching checkout, sell or till code, run the whole flow.
- Changing dependencies: write the lockfile with the pinned pnpm (`npx pnpm@11.0.9 install --lockfile-only`), install
  with the local pnpm, then **build the web Docker image** — pnpm 9 and 11 hoist differently. Do not add
  `kysely-codegen` as a dependency.
- Never print `.env*` values. `.env.local` files and `TEST-LOGINS.md` are gitignored.

**Database:** numbered additive migrations in `db/migrations`; **a migration is frozen the moment it is pushed** (the
runner checksums each file) — fix mistakes with a new one. A new enum value cannot be used in the transaction that adds
it, so adding and using it takes two files. RLS is deny-all with no policies; authorization is in the API. After a
migration run `pnpm --filter @fonology/api db:types`. Roles: `fonology_owner` (owns the schema, runs migrations),
`fonology_api` (the app's login, BYPASSRLS, no DDL).

**Multi-shop:** every till-owned row has a `shop_id`; the shop is never taken from a field an employee controls
(`readShop` / `writeShop`). The public site and online orders, repairs and trade-ins belong to the hub shop. Stock is
per shop; online stock is the sum across shops. Refunds come out of the refunding shop's drawer.

**Checkout:** cart → `POST /orders` (server prices everything, including delivery) → Stripe PaymentIntent → signature-verified
webhook marks it paid and consumes stock. Sell/trade-in (`POST /sell/requests`) is public. The till's `completeSale` is
one transaction; split payments must sum exactly to the total.

## 12. Print agent and the shop hardware

The agent runs on the till PC as a **Windows Scheduled Task at logon** (not a service: a LocalSystem service runs in
an isolated session and cannot see printers; the logon trigger repeats every 10 minutes as a watchdog). It long-polls
`GET /print/jobs/next` and never accepts inbound connections. Install: `apps/print-agent/install/install.cmd`
(needs Node 20+; asks for the API URL and a token created in Settings → Print agents, shown once). `dist/` is not in
git: run `pnpm --filter @fonology/print-agent build` and copy `dist` and `install` side by side to the till PC. Run the
installer **signed into the Windows account staff use every day** — the task, the program folder and the token file
belong to whoever ran it, and the shop logs out nightly. The **newest token is the one that prints**; creating one
demotes the others in that shop (switch the old ones off). The agent refuses a kind of job until that
printer's exact Windows name (`Get-Printer` on the till PC) is set under **Admin → Printers → Printer names on the
till PC** (per shop, `shops.printer_config.label|receipt.windowsPrinterName`; the agent reads it on its next heartbeat).
A blank name means that printer isn't set up: its jobs fail after three tries and the other printer keeps working,
so a shop can run with only its label printer. **Create a shop's token with that shop selected at the top** — a new
token demotes the others in the shop it is created for. The Brother driver ignores any label length a program asks
for, so each label PC needs "Continuous Tape Format" forms named `Fonology …` saved in the driver (Printing
Preferences → Advanced); the agent takes the shortest one the label fits. Template labels (Admin → Labels) print through the agent too: **Print label** saves the template and queues a `shelf_label` job with the template's id, the server adds the template's `lines`, and the agent draws them centred with the price line large (`renderTemplateLabel`), sized for the 60mm format. An agent older than that prints the same template as an ordinary shelf label. `GET /shop` called with an agent's token returns that agent's own shop's name, address and phone (`agentShopId`), so each shop's papers carry its own details (except the email: every receipt prints `info@fonology.co.uk` at the client's request; the API sends agents that address, and agent 0.2.3 also has it fixed in `receipt.ts`); everyone else gets the hub's. Shop 2 (F02) has a Brother QL-700 (its Editor
Lite lamp must be off, or Windows sees a USB drive instead of a printer) and a Q200 receipt printer (80mm, USB + LAN, ESC/POS; no brand on it, most likely an Xprinter), set up in Windows as `Fonology Receipt` with the Generic / Text Only driver like shop 1. A receipt's barcode is Code 39 when that fits a 512-dot head and Code 128 when it does not (`receiptBarcode`, agent 0.2.1): these printers silently drop a barcode wider than the paper, and a 17-character reference is 549 dots in Code 39 but 444 in Code 128.

Delivery is **at-most-once**: an on-disk marker is written before the first byte and cleared after the ack. Marker
absent → safe to requeue; marker present → a receipt becomes `unconfirmed` and is never auto-reprinted (a duplicate
receipt looks like return fraud; a duplicate label only wastes an inch of roll). A job Windows holds (printer out of
paper or off) is taken back out of the Windows queue when the agent gives up on it, so it cannot print by surprise
after a Reprint; the "Did this come out?" row says whether that worked. Printer settings live in
`shops.printer_config`; only the API URL and token are local (`agent.json`). Cards: two machines (Shift4, Dojo) keyed
by hand — the till has "Send to machine" / "Card approved" / "Declined"; reconcile day-close card totals against each
machine's settlement report. There is no cash drawer.

**Unverified until someone tests with the real printers** (Brother QL-600 label, eposnow POS80GXa receipt, 80mm):
the `£` codepage (cp437 `0x9C`), cutter behaviour, column count (48 since agent 0.2.2; a printer set to 42-column mode wraps, so run test print 1 at shop 1 after updating it), feed-before-cut, label origin and roll
size (62mm continuous assumed), the long receipt barcode (test print 4 has one the size of a real reference; also scan a
real sale receipt), and cp852 on this clone. The Q200 at shop 2 printed tests 1-4 on 31 Dec 2026: 48 columns (576 dots), `£`, cp852 accents and both barcodes came out; still to confirm are the scans and the 0.2.2 cut spacing. Names: labels are
drawn by Windows and print every script; receipts print European accents by switching to cp852, while Chinese,
Arabic and Urdu print as `?` on receipts only. Use the admin **Printers** page test prints and photograph them. Use the 80mm THM80 roll in the receipt printer — the
57mm card-machine roll fits but prints squashed.

## 13. Legal assumptions the owner must confirm

**About 14 legal pages and a footer legal block, filled in with the owner's answers on 2026-11-07 (company facts in `apps/web/src/lib/legal.ts`). Trading company: Zakaso LTD. The ICO complaint right appears only on `/privacy` and `/data-protection-complaints`.**

Returns, shipping, terms and privacy pages read the address, phone, email, returns window, ID-document retention and
next-day cut-off from `shop_settings`; everything else is drafted wording: faulty goods 30 days, change-of-mind at
least 14 days online, vapes and unlocked phones excluded, Scots law, records kept six years, no analytics cookies.
Still needed: **ICO registration** and a **second-hand dealer licence** (the owner has neither, so no page claims them),
`/about` and `/faq` copy, proof that the homepage reviews are real, and a solicitor's read before opening. Stripe.js
loads only on product pages, in a bag that has items, and at checkout; the cookie page says so.

## 14. Known open items (as of the last audit)

- Staff-signed-in browsers cannot submit customer forms (repair booking, trade-in, checkout are refused with "sign out or use a private window"), and a locked session blocks all writes. Test customer flows through the public API or a private window; staging's idle lock was raised to 240 minutes for testing (the setup file says 10 — a wipe and re-seed restores it).
- Fixed 2026-10-11 (admin walk-through): shipped orders email the customer; the job parts picker hides variation parents; till sale lines carry the variation label (migration 0114, new sales only); the day-close tender split says it is counter and repair takings; "Everything came back" on Returns. Still open: Stripe.js loads on a product page or once the bag has items (for the Clearpay message), so the cookie wording covers that — it does not load sitewide.
- Fixed 2026-10-11: a paid click-and-collect order had no way to be handed over (only Cancel showed); cancelling a paid online order now refuses until it is refunded (it used to restock and keep the customer's money), and the Online orders screen shows the refusal. A job can be marked Done with a balance owing, but Collected asks for it first. Goods in moves stock again since 0123 (see section 11).
- Fixed 2026-10-11: setup-shop never applied the till float to the per-shop table (screen said £150, file said £50); migration 0112 lets a request booked at an older price become a job after a price rise. Staging still shows the old £150 float because setup only runs on an empty database.
- Fixed 2026-10-12: a skip link and a (hidden) `<h1>` on `/shop`; Coolify's own configuration is backed up nightly (server script, not in the repo); a staff member at a non-hub shop could convert another shop's repair request by id (the list was already scoped) — now 404. Second shop tested on staging: F02 code is automatic, stock is per shop, a master-linked product shows one listing with the combined stock, online orders land in the hub's sequence.
- Fixed 2026-10-14 (VPS testing report, eight items): part grades renamed Original / Premium / Budget (0115, names are rows in repair_sub_types; internal keys oem/copy stay); the homepage warranty chips and part-grade cards read the same list as the repair flow; a Diagnosis-only repair needs no price (offered on every active device at 0, shown as "priced after diagnosis"); the inventory change log leaves out the system's own sale, order, repair-part and refund-restock movements (still recorded); a star at the till belongs to the folder it was tapped in (0116, null folder = All products, old stars stay All products); a mobile phone product (Mobiles category or under) needs a 15-digit, unique IMEI on every variation (0117, set per variation, never in bulk); admin pages wrap on a phone (best-effort CSS, not checked on a real device). Till variation picker (FON-008): a failed load now says so instead of "No variants"; the real cause (found 2026-10-16 from the tester's PIN-switch steps) was that a PIN-switched till session is "pos only" and only an allowlist of /admin reads (middleware/auth.ts POS_ONLY_ALLOWED_ADMIN_READS) is open to it — the allowlist still named the old /variants route after the variations rebuild renamed it /variations. When a till screen starts calling a new /admin read, add it to that list.
- Still open: red-on-white contrast, mobile performance, hardcoded marketing figures on the home page, Stripe events other than `payment_intent.succeeded` / `refund.updated` ignored.
- The firewall service starts after Docker, so containers are briefly reachable at boot before the rules load.
- Next.js 15 leaves maintenance support around 21 October 2026 — plan the upgrade.
- Coolify's `.env`, a second copy of every secret, and 2FA on every admin account are the owner's job.

## 15. Local development

Needs Docker Desktop, Node 22 and pnpm (`corepack enable` picks the version pinned in `package.json`).
`pnpm setup:env` writes the local `.env.local` files with dev-only values; nothing from production is needed.
Card checkout locally needs your own Stripe **test** keys in them (see the top of `scripts/setup-env.mjs`).

```bash
pnpm install
pnpm setup:env && pnpm stack:up && pnpm db:migrate && pnpm storage:setup && pnpm db:seed   # first time
cd apps/api && npx tsx src/server.ts      # wait for "[api] listening on :4000"
cd apps/web && pnpm run dev               # http://localhost:3000
pnpm typecheck && pnpm lint
```

`docker-compose.dev.yml` gives Postgres 17 on `:55432`, Garage on `:3900`/`:3902` and Mailpit (SMTP `:1025`, inbox
`http://localhost:8025`). The local database is a **test** database; copy nothing from it to production. Use
`localhost`, never `127.0.0.1`, for `NEXT_PUBLIC_API_BASE_URL` (different origin, breaks the cookie). From Git Bash,
`docker compose exec … /garage …` and any `docker exec`/`docker cp` with a /path needs `MSYS_NO_PATHCONV=1` or Git Bash rewrites the path.
