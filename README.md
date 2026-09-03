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

## Running with Docker

The image contains only code and dependencies; all state lives on a named volume mounted at `/data`.

1. Create `.env` as in **Setup**, and set `QBO_REDIRECT_URI` to the public URL of the deployment plus `/callback`. Set `TZ` to your local zone — the campaign scheduler fires on **local wall-clock time**, and a container defaults to UTC, so leaving it unset shifts every scheduled send by your UTC offset.
2. `docker compose up -d --build`
3. Open the app and click **Connect to QuickBooks**.

The app listens on 3000 inside the container and does not terminate TLS. Put it behind a reverse proxy (Caddy, nginx, a Cloudflare tunnel) for the HTTPS callback URL that Intuit production requires.

**Run exactly one replica.** The scheduler sends on a 60-second interval inside the app process, and every store rewrites its whole JSON file without locking — a second container would double-send campaigns and clobber writes.

### State and backups

These five files live on the `outreach-data` volume, not in the image:

`tokens.json`, `outreach-settings.json`, `outreach-campaigns.json`, `outreach-groups.json`, `outreach-log.json`

Note that **SMTP/IMAP credentials are not environment variables** — they are entered on the `/settings` page and stored in `outreach-settings.json`. The volume therefore holds secrets; back it up somewhere private:

```sh
docker run --rm -v outreach-data:/data -v "$PWD:/backup" alpine \
  tar czf /backup/outreach-data.tgz -C /data .
```

Outside Docker nothing changes: `DATA_DIR` is unset, so `npm start` still reads and writes these files in the repo root.

## Going to production

Development keys only ever connect to **sandbox** companies — attempting to authorize a real QuickBooks company with them fails with "There is no sandbox companies found for the user." Connecting real customer data requires production keys, which have two prerequisites:

1. **App assessment questionnaire.** Production keys are released only after Intuit's security team reviews your questionnaire (legal, technical, and security details about the app and business), plus the Production Settings tab. Budget lead time for this.
2. **HTTPS redirect URI.** Production rejects plain `http://localhost` URIs. Run a tunnel (e.g. ngrok) to get a public HTTPS URL, register it as the production redirect URI, and set `QBO_REDIRECT_URI` to it.

Then set `QBO_ENVIRONMENT=production` with the production Client ID/Secret in `.env`. No code changes are needed — `apiBase()` in `src/qbo/api.js` switches the API host off that variable.

**Tip:** authorize in a private/incognito window. An existing QuickBooks session in your browser can attach the consent screen to the wrong account.
