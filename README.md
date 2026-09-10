# Project Outreach

Web dashboard for QuickBooks Online customer follow-up. Lists every active customer with their last invoice date and flags anyone who hasn't ordered in 6+ months.

## Setup

1. Copy `.env.example` to `.env` and fill in the Client ID and Client Secret from your app at [developer.intuit.com](https://developer.intuit.com).
2. In that app's **Keys & credentials** settings, add `http://localhost:3000/callback` under Redirect URIs (must match `QBO_REDIRECT_URI` exactly).
3. `npm install`
4. `npm start`, then open http://localhost:3000 and click **Connect to QuickBooks**.

Tokens are stored in `tokens.json` (gitignored) and refreshed automatically. Use the **Disconnect** button (or delete `tokens.json`) to reconnect to a different company.

## How it works

- `src/server.js` — Express routes: dashboard (`/`), OAuth (`/connect`, `/callback`), `/disconnect`. Caches QBO data for 5 minutes; **Refresh data** forces a refetch.
- `src/qbo/auth.js` — Intuit OAuth 2.0 flow and token persistence (`intuit-oauth`).
- `src/qbo/api.js` — Pulls all active customers and all invoices via the QBO query API, then computes each customer's last invoice date. Status: `overdue` (> 183 days), `active`, or `never` (no invoices).

## Outreach emails

Sending account, cooldown and exclusions live on the **Settings** page (`/settings`); the emails themselves live on the **Campaigns** page (`/campaigns`).

- **Outreach account** — the address emails are sent from and replies come back to. Enter its SMTP details (presets for Outlook/M365 `smtp.office365.com:587` and Gmail `smtp.gmail.com:587`). For Gmail testing, use an [app password](https://myaccount.google.com/apppasswords) (requires 2FA). **Save & send test email** delivers a sample to the outreach inbox itself.
- **Template** — each campaign has its own subject and body, with `{{name}}`, `{{lastOrderDate}}`, `{{daysSince}}` placeholders. Two buttons can be appended: **Reorder now** and **Request a new order**. They are `mailto:` links back to the outreach address with a prefilled reply (reorder request, or a request to speak with a sales rep) — one click in the customer's mail client opens a ready-to-send response. The order follow-up campaign has them on; promos default to off, since response classification keys off those subjects.
- **Order follow-up campaign** — the standing campaign, always present and never deletable (pause it instead). It runs monthly, on either a fixed day of the month or an nth weekday, and emails all currently-overdue customers outside the **cooldown** window (default 30 days, so nobody is re-emailed too soon). The server must be running at fire time; missed slots older than 24h are skipped, never bulk-replayed. Send history lives in `outreach-log.json` (gitignored) and feeds the dashboard's "Last contacted" column.
- **Promo campaigns** — any number of extra campaigns for promotions and announcements. Each has its own wording and sends to the customer **groups** you attach to it, either by hand or once at a scheduled date and time. Promos skip the cooldown and the "already responded" hold — a promo is a different conversation from an overdue nudge — but they always honor the exclusion list and always require an email address. Campaigns live in `outreach-campaigns.json` (gitignored).
- **Follow-up states** — the dashboard's "Overdue for follow-up" counter only counts overdue customers who still need action. Overdue customers already emailed within the cooldown window show **✉ Emailed**, and those who replied to outreach show **💬 Responded** (until they place a new order) — both counted in the **Contacted** tile instead. Responded customers are never auto-emailed by the recurring campaign. All of this persists in `outreach-log.json`.
- **Exclusions** — two persistent lists (managed in Settings, enforced on every send path: manual and scheduled). *Email patterns*: a customer is skipped when their email contains a saved string (case-insensitive), e.g. `company1.com` excludes `name@company1.com` — handy when several contacts share a parent company. *Specific customers*: use the **Exclude** button on a dashboard row (and remove from Settings or via the same button). Excluded customers show a ✕ badge on the dashboard and appear in a collapsed "excluded" list on the draft page, never in the recipient checkboxes.
- **Send now** — **Review & send** on any campaign shows its resolved recipients (cooldown rows unchecked for follow-up), a live preview, and a confirm button. Customers who are excluded or have no email on file are listed separately. Posted recipient ids are re-checked against the campaign's audience before anything is sent.

## Customer groups

The **Groups** page (`/groups`) builds reusable audiences that campaigns target. A group's membership is *(rules) ∪ (added by hand) − (removed by hand)*:

- **Rules** — order status (overdue / active / never ordered), a days-since-last-order range, an email substring, a name substring, and whether an email address is required. A day range only matches customers who have ordered, since customers who never ordered have no "days since". Turn the rules off entirely to build a group by hand.
- **Overrides** — **Add** and **Remove** on any row pin a customer in or out regardless of the rules. An override is only stored when it disagrees with the rules, so tightening a rule later doesn't leave stale pins behind.
- Attaching groups to the **order follow-up** campaign *narrows* it — it still only emails overdue customers, but only those in the chosen groups. Leave them unchecked for every overdue customer. A promo with no groups has no recipients.
- Groups live in `outreach-groups.json` (gitignored).

## Analytics

The **Analytics** page (`/analytics`) measures whether outreach is paying off:

- **Reorder revenue** — when a customer responds with a **Reorder** (the CTA button), the app automatically pulls the amount of their most recent QBO invoice (`TotalAmt`) and counts it as the reorder's value — a reorder repeats their usual order, so the last invoice is what it's worth, even before the new invoice is entered. Interest-only responses (**New order** inquiries and plain replies) are logged without an amount. Shown as a total, a monthly bar chart (by response month), and per-customer.
- **Responses** — detected two ways. *Automatic:* the app scans the outreach inbox over IMAP (host/port on the Settings page; same username/password as SMTP) for replies from contacted customers, recognizing the CTA button subjects ("Reorder request" / "New order inquiry") vs. plain replies. Scans run on page load (throttled to every 15 min) or via **Check inbox for responses**. *Manual:* a **Mark responded** button per customer for responses that arrive by phone or from another address.
- **Campaign scope** — the selector at the top scopes the funnel to one campaign's sends, defaulting to the order follow-up campaign so promo sends don't dilute its numbers. Replies are matched by sender address and carry no campaign of their own, so each is attributed to whichever campaign contacted that customer.
- Send/response history lives in `outreach-log.json` (gitignored). Sends recorded before campaigns existed carry no campaign id and count as follow-up.

Reorder values are estimates until the actual invoice is entered in QBO — the app assumes a reorder is worth the same as the customer's previous order.

> **Outlook note:** Microsoft disables basic SMTP AUTH by default for existing tenants after **December 2026** (full retirement announced for 2027). This app's generic SMTP settings work until then; plan to switch the outreach account to an email API or OAuth-based relay afterward.

## Deploying to another device with Docker

The image contains only code and dependencies; all state lives on a named volume mounted at `/data`.

**Build on the target device rather than shipping an image.** A `docker save` tarball carries a single CPU architecture, so an image built here on x86_64 will not run on an ARM device (a Pi, an ARM NAS). Building from source is also identical on Linux and Windows, so the steps below work either way.

### 1. Install Docker on the device

- **Linux:** Docker Engine plus the Compose plugin (`docker compose version` should print v2.x).
- **Windows:** Docker Desktop, with **Settings → General → Start Docker Desktop when you log in** enabled. Without it, `restart: unless-stopped` never fires after a reboot because the daemon itself is not running.

### 2. Copy the project across

Clone the repo, or copy the folder minus `node_modules`.

`.env` is gitignored, so **it will not come with a clone** — copy it over separately or recreate it from `.env.example` by hand.

### 3. Note the device's LAN IP

`hostname -I` on Linux, `ipconfig` on Windows. Give the device a static IP or a DHCP reservation on your router: the address goes into the QuickBooks redirect URI, and a changed DHCP lease breaks the OAuth callback.

### 4. Fill in `.env` on the device

```sh
QBO_CLIENT_ID=...
QBO_CLIENT_SECRET=...
QBO_ENVIRONMENT=sandbox
QBO_REDIRECT_URI=http://192.168.1.50:3000/callback   # the device's LAN IP
TZ=America/New_York
```

`QBO_REDIRECT_URI` must be added verbatim under **Redirect URIs** for your app at developer.intuit.com. Plain `http://` is accepted for **sandbox only** — production keys reject it (see *Going to production*). Set `TZ` to your local zone: the campaign scheduler fires on **local wall-clock time**, and a container defaults to UTC, so leaving it unset shifts every scheduled send by your UTC offset.

Compose refuses to start if any of the three required `QBO_*` values are missing, rather than starting and failing later with an opaque Intuit error.

### 5. Start it

```sh
docker compose up -d --build
docker compose ps          # wait for STATUS to read "healthy", not just "running"
```

### 6. First-run setup, in this order

1. Open `http://<device-ip>:3000` and click **Connect to QuickBooks**.
2. Go to **/settings** and enter the outreach address plus the SMTP and IMAP credentials.

Step 2 is not optional on a new device: **SMTP/IMAP credentials are not environment variables.** They are stored in `outreach-settings.json` on the volume, so a fresh deployment starts with none.

### Security

The dashboard has **no login**. Anyone who can reach port 3000 can read the SMTP password on the settings page and send campaigns to your customers. Keep the device on a trusted LAN and do not port-forward the port or expose it to the internet. To restrict access to the device itself, change the mapping in `docker-compose.yml` to `"127.0.0.1:3000:3000"` and reach it over an SSH tunnel. To move it off port 3000 on the host, set `APP_PORT` in `.env`.

The app does not terminate TLS. For the public HTTPS callback URL that Intuit production requires, put it behind a reverse proxy (Caddy, nginx, a Cloudflare tunnel).

**Run exactly one replica.** The scheduler sends on a 60-second interval inside the app process, and every store rewrites its whole JSON file without locking — a second container would double-send campaigns and clobber writes.

### Day-to-day

```sh
docker compose logs -f app          # follow logs (rotated at 3 x 10MB)
docker compose ps                   # health status
docker compose exec app date        # confirm the container's local time matches TZ
git pull && docker compose up -d --build   # update to a new version
```

The timezone check is the one worth doing on a new device — the scheduler fires on
local wall-clock time, so a wrong `TZ` silently shifts every send. The authoritative
check is what **Node** sees, because Node reads the zone from its own bundled ICU
data rather than from the OS:

```sh
docker compose exec app node -e "console.log(new Date().toString())"
```

It should print your local zone (e.g. `GMT-0400 (Eastern Daylight Time)`), not `GMT+0000`.

### State and backups

These five files live on the data volume, not in the image:

`tokens.json`, `outreach-settings.json`, `outreach-campaigns.json`, `outreach-groups.json`, `outreach-log.json`

Compose prefixes the volume with the project name, so its real name is `project-outreach_outreach-data` — `docker volume ls` confirms it. Passing the bare `outreach-data` to `docker run` does not error; it silently creates a new empty volume, so the backup would write an empty archive and the restore would do nothing.

The volume holds secrets — the SMTP password and the QuickBooks tokens — so back it up somewhere private:

```sh
docker run --rm -v project-outreach_outreach-data:/data -v "$PWD:/backup" alpine \
  tar czf /backup/outreach-data.tgz -C /data .
```

To restore into a fresh volume (stop the app first, or it will overwrite what you restore):

```sh
docker compose down
docker run --rm -v project-outreach_outreach-data:/data -v "$PWD:/backup" alpine \
  tar xzf /backup/outreach-data.tgz -C /data
docker compose up -d
```

Outside Docker nothing changes: `DATA_DIR` is unset, so `npm start` still reads and writes these files in the repo root.

## Deploying from a published image

The section above builds on the target device. For a remote server it is usually better to build once, push to a registry, and let the server only pull — the server then needs no source, no Node, and no build toolchain. `docker-compose.deploy.yml` is that deployment: copy it and a `.env` to the server, and nothing else.

Images publish to Docker Hub at `docker.io/natemcandrews/project-outreach`. Registry paths must be all-lowercase.

**Pushing requires a login; pulling a *public* repo does not.** That asymmetry is the whole trick: you authenticate once on your own machine, and the server — which only ever pulls — needs no credentials at all. Choosing Docker Hub over another registry does not remove the publish-side login; making the repo public is what removes the deploy-side one.

### 1. One-time: log in on your machine

Create an access token at **hub.docker.com → Account settings → Personal access tokens** with **Read & Write** scope, then:

```sh
echo "$DOCKERHUB_TOKEN" | docker login docker.io -u natemcandrews --password-stdin
```

Use a token rather than your account password, and `--password-stdin` rather than `-p`: it keeps the secret out of your shell history and out of the process list.

### 2. Build and push

A server is almost always `linux/amd64`, and the build otherwise targets whatever your dev machine is — an ARM Mac silently produces an arm64 image that dies on an amd64 VPS with `exec format error`. Name the platform explicitly:

```sh
docker buildx build --platform linux/amd64 \
  -t natemcandrews/project-outreach:0.1.0 \
  -t natemcandrews/project-outreach:latest \
  --push .
```

Tag a real version alongside `latest`. `latest` deploys fine but leaves nothing to roll back to. To cover an ARM server (a Pi, Graviton) from the same command, pass `--platform linux/amd64,linux/arm64`; buildx pushes a multi-arch manifest and each host pulls the variant it needs.

The build reads your working tree, not the last commit, so commit before tagging if the version number is meant to identify a state of the repo.

### 3. One-time: confirm the repo is public

The first push creates the repo, public by default — but confirm it at **hub.docker.com → the repo → Settings → Visibility**, because a private repo is the one thing that forces a `docker login` on the server. This is worth thirty seconds: a private repo fails at pull time as `denied` or `manifest unknown`, which reads like a typo in the image name rather than a permissions problem.

Public also means the image layers are world-readable. That is fine here — the image holds only code and dependencies, both already public on GitHub. Every secret lives in `.env` or on the data volume, and neither is in the image. Keep it that way: do not `COPY .env` into the Dockerfile.

If you would rather keep it private, leave it private and run the same `docker login` on the server with a **Read-only** token.

### 4. On the server

Copy `docker-compose.deploy.yml` and a `.env` into a directory, then:

```sh
docker compose -f docker-compose.deploy.yml up -d
docker compose -f docker-compose.deploy.yml ps   # wait for "healthy", not just "running"
```

No `docker login`, no clone, no build. The `.env` takes the same `QBO_*` values and `TZ` as a from-source deployment, plus four optional ones this compose adds: `IMAGE` (default `docker.io/natemcandrews/project-outreach`), `IMAGE_TAG` (default `latest`), `BIND_ADDR` (default `127.0.0.1`), and `APP_PORT` (default `3000`).

Then do the first-run setup — connect QuickBooks, then fill in `/settings` — exactly as in step 6 above. SMTP and IMAP credentials are not environment variables and do not travel in the image; a fresh volume starts with none.

**This compose binds the port to `127.0.0.1` by default, unlike the dev one.** The dashboard has no login, so an internet-facing server must not publish it directly. Put a reverse proxy in front to terminate TLS and add authentication, point it at `127.0.0.1:3000`, and set `QBO_REDIRECT_URI` to the proxy's public HTTPS URL — which also satisfies the HTTPS callback that Intuit production requires. Set `BIND_ADDR=0.0.0.0` only on a trusted private network.

### Updating and rolling back

Publish a new image with step 2, then on the server:

```sh
docker compose -f docker-compose.deploy.yml pull
docker compose -f docker-compose.deploy.yml up -d
```

`pull_policy: always` means `up -d` on its own also re-pulls a moved `latest`. To roll back, set `IMAGE_TAG` to the previous version in `.env` and run `up -d` again. Neither touches your data: state lives on the volume, not in the image.

Anonymous pulls from Docker Hub are rate-limited per IP. One server pulling on deploys is nowhere near the limit, but a CI job or a restart loop that pulls repeatedly can trip it; `docker login` on the server with a read-only token raises the ceiling if you ever hit it.

### Testing this compose before you push

`pull_policy: always` means the deploy compose always goes to the registry, so pointing it at an image you just built locally fails with `denied` — the same error as an unpublished or private repo. To smoke-test it against a local build, override that one field:

```sh
docker buildx build --platform linux/amd64 -t natemcandrews/project-outreach:latest --load .
printf 'services:\n  app:\n    pull_policy: never\n' > local-test.yml
docker compose -f docker-compose.deploy.yml -f local-test.yml up -d
```

Note `--load` rather than `--push`, which puts the image in your local daemon instead of the registry. `--load` handles only one platform at a time, so it cannot be combined with a multi-arch `--platform` list.

Worth checking while it runs, since these are the failures that are quiet in production:

```sh
curl -s localhost:3000/healthz                                   # {"ok":true,...}
docker compose -f docker-compose.deploy.yml -f local-test.yml ps # "healthy", and 127.0.0.1:3000->3000
docker exec project-outreach-app-1 node -e "console.log(new Date().toString())"
docker exec project-outreach-app-1 sh -c 'id; touch /data/.w && echo WRITE OK && rm /data/.w'
```

The last two are the ones that bite: a wrong `TZ` silently shifts every scheduled send, and a `/data` the runtime user cannot write kills the app on the first token refresh. Expect `uid=1000(node)` and your local zone, not `GMT+0000`.

Then tear the test down — `-v` also drops the empty volume, so it does not shadow a later real deployment:

```sh
docker compose -f docker-compose.deploy.yml -f local-test.yml down -v
```

### Publishing somewhere else

Set `IMAGE` in the server's `.env` and retag in step 2; nothing else in the compose changes. GitHub Container Registry (`ghcr.io/natemcandrews/projectoutreach`) is the obvious alternative since the repo already lives there, with two differences: new GHCR packages are **private** by default, so publishing one needs an extra visibility change under *Package settings → Change visibility*, and GHCR does not rate-limit anonymous pulls.

One caveat specific to this machine: Docker Desktop currently routes registry traffic through an internal proxy that exempts only Docker Hub, so `docker pull` from `ghcr.io` fails with `denied` here even when logged in and even for images that are genuinely public. Docker Hub is unaffected. If you switch to GHCR, expect to fix that proxy setting first.

## Going to production

Development keys only ever connect to **sandbox** companies — attempting to authorize a real QuickBooks company with them fails with "There is no sandbox companies found for the user." Connecting real customer data requires production keys, which have two prerequisites:

1. **App assessment questionnaire.** Production keys are released only after Intuit's security team reviews your questionnaire (legal, technical, and security details about the app and business), plus the Production Settings tab. Budget lead time for this.
2. **HTTPS redirect URI.** Production rejects plain `http://localhost` URIs. Run a tunnel (e.g. ngrok) to get a public HTTPS URL, register it as the production redirect URI, and set `QBO_REDIRECT_URI` to it.

Then set `QBO_ENVIRONMENT=production` with the production Client ID/Secret in `.env`. No code changes are needed — `apiBase()` in `src/qbo/api.js` switches the API host off that variable.

**Tip:** authorize in a private/incognito window. An existing QuickBooks session in your browser can attach the consent screen to the wrong account.
