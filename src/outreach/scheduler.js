const settingsStore = require('./settings');
const campaignsStore = require('./campaigns');
const mailer = require('./mailer');
const audience = require('./audience');
const outreachLog = require('./log');
const auth = require('../qbo/auth');
const api = require('../qbo/api');

const CHECK_INTERVAL_MS = 60 * 1000;
const STALE_MS = 24 * 3600000;
let timer = null;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ORDINALS = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', '-1': 'last' };

// A campaign schedule is one of:
//   'none'    — manual sends only
//   'monthly' — recurring; `mode` picks which day of the month it lands on
//               'dayOfMonth' a fixed date, e.g. the 9th
//               'weekday'    an nth weekday, e.g. the first Monday (ordinal -1 = last)
//   'once'    — a single send at `runAt`, then done
function scheduleMode(schedule) {
  return schedule.mode === 'weekday' ? 'weekday' : 'dayOfMonth';
}

// Date of the nth `dow` in the given month. ordinal -1 means the last one.
// Returns a Date at midnight local time.
function nthWeekdayOfMonth(year, month, ordinal, dow) {
  if (ordinal === -1) {
    const last = new Date(year, month + 1, 0); // last day of `month`
    last.setDate(last.getDate() - ((last.getDay() - dow + 7) % 7));
    return last;
  }
  const first = new Date(year, month, 1);
  const offset = (dow - first.getDay() + 7) % 7;
  return new Date(year, month, 1 + offset + (ordinal - 1) * 7);
}

// Next fire time strictly after `after` for a monthly schedule.
function nextRunAfter(schedule, after) {
  const [hh, mm] = (schedule.time || '09:00').split(':').map(Number);
  const mode = scheduleMode(schedule);
  const dow = clampDayOfWeek(schedule.dayOfWeek);
  const ordinal = clampOrdinal(schedule.weekOrdinal);
  const dom = clampDayOfMonth(schedule.dayOfMonth);
  const from = new Date(after);

  // Try this month, then the next two — an nth-weekday slot always exists within
  // the following month, so this can't run out of candidates.
  for (let i = 0; i < 3; i += 1) {
    const candidate =
      mode === 'weekday'
        ? nthWeekdayOfMonth(from.getFullYear(), from.getMonth() + i, ordinal, dow)
        : new Date(from.getFullYear(), from.getMonth() + i, dom);
    candidate.setHours(hh, mm, 0, 0);
    if (candidate > after) return candidate;
  }
  return null;
}

function clampDayOfMonth(v) {
  return Math.min(Math.max(Number(v) || 1, 1), 28);
}
function clampDayOfWeek(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 6 ? n : 1;
}
// 1st–4th, or -1 for the last occurrence in the month
function clampOrdinal(v) {
  const n = Number(v);
  if (n === -1) return -1;
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : 1;
}

// 'YYYY-MM-DDTHH:MM' from <input type="datetime-local"> — no offset, so JS
// parses it as local time, which is what the user picked.
function parseRunAt(runAt) {
  if (!runAt) return null;
  const d = new Date(runAt);
  return Number.isNaN(d.getTime()) ? null : d;
}

// The slot this campaign is currently owed, which may be in the past — that is
// what tells tick() to fire. Null when nothing is pending.
function dueTime(campaign) {
  const schedule = campaign.schedule || { type: 'none' };
  if (schedule.type === 'monthly') {
    // First activation: fire at the next scheduled time, not immediately.
    const anchor = campaign.lastFiredAt || campaign.createdAt || new Date().toISOString();
    return nextRunAfter(schedule, new Date(anchor));
  }
  if (schedule.type === 'once') {
    return schedule.firedAt ? null : parseRunAt(schedule.runAt);
  }
  return null;
}

// Upcoming fire time for display, or null if nothing is scheduled.
function nextRunFor(campaign) {
  if (!campaign || !campaign.enabled) return null;
  const schedule = campaign.schedule || { type: 'none' };
  if (schedule.type === 'once') return schedule.firedAt ? null : parseRunAt(schedule.runAt);
  if (schedule.type !== 'monthly') return null;
  // Computed from the later of lastFired and now, so a long-stopped server
  // doesn't "catch up" with a burst of past sends.
  const anchor = campaign.lastFiredAt ? new Date(campaign.lastFiredAt) : new Date();
  const after = new Date(Math.max(anchor.getTime(), Date.now() - CHECK_INTERVAL_MS));
  return nextRunAfter(schedule, after);
}

// Every enabled campaign's next run, soonest first.
function getNextRun() {
  return campaignsStore
    .list()
    .map((campaign) => ({ campaign, at: nextRunFor(campaign) }))
    .filter((entry) => entry.at)
    .sort((a, b) => a.at - b.at);
}

// Human-readable schedule, e.g. "first Monday of every month at 09:00".
function describe(campaign) {
  if (!campaign) return '';
  const schedule = campaign.schedule || { type: 'none' };
  if (schedule.type === 'once') {
    const at = parseRunAt(schedule.runAt);
    if (!at) return 'One-off send — no date set';
    return `${schedule.firedAt ? 'Sent' : 'One-off send'} ${at.toLocaleString()}`;
  }
  if (schedule.type !== 'monthly') return 'Manual sends only';

  const time = schedule.time || '09:00';
  if (scheduleMode(schedule) === 'weekday') {
    const ordinal = ORDINALS[String(clampOrdinal(schedule.weekOrdinal))];
    return `${ordinal} ${WEEKDAYS[clampDayOfWeek(schedule.dayOfWeek)]} of every month at ${time}`;
  }
  const dom = clampDayOfMonth(schedule.dayOfMonth);
  const suffix = dom % 10 === 1 && dom !== 11 ? 'st' : dom % 10 === 2 && dom !== 12 ? 'nd' : dom % 10 === 3 && dom !== 13 ? 'rd' : 'th';
  return `${dom}${suffix} of every month at ${time}`;
}

// Builds the context resolveRecipients needs. Shared with the draft routes so a
// preview and a real send can never disagree about who is eligible.
function buildContext(customers, settings) {
  return {
    customers,
    settings: settings || settingsStore.load(),
    lastContacted: mailer.getLastContacted(),
    lastResponded: outreachLog.getLastResponded(),
  };
}

async function runCampaign(campaign) {
  const session = await auth.getValidClient();
  if (!session) {
    throw new Error('QuickBooks is not connected');
  }
  const settings = settingsStore.load();
  const { customers } = await api.getCustomerFollowUpData(
    session.client,
    session.realmId,
    settingsStore.overdueDays(settings)
  );
  const { eligible } = audience.resolveRecipients(campaign, buildContext(customers, settings));

  if (!eligible.length) {
    console.log(`[scheduler] ${campaign.name} fired — no eligible recipients.`);
    return 0;
  }
  const results = await mailer.sendBatch(eligible, campaign);
  const sent = results.filter((r) => r.ok).length;
  const failed = results.length - sent;
  console.log(`[scheduler] ${campaign.name} fired — ${sent} sent${failed ? `, ${failed} failed` : ''}.`);
  return sent;
}

// Records the fire before sending so a crash mid-send can't double-send next tick.
function markFired(campaign) {
  const firedAt = new Date().toISOString();
  const fields = { lastFiredAt: firedAt };
  if (campaign.schedule.type === 'once') {
    fields.schedule = { ...campaign.schedule, firedAt };
  }
  campaignsStore.patch(campaign.id, fields);
}

async function tick() {
  for (const campaign of campaignsStore.list()) {
    if (!campaign.enabled || campaign.schedule.type === 'none') continue;

    const due = dueTime(campaign);
    if (!due || due.getTime() > Date.now()) continue;

    // Guard against firing for long-past slots after downtime: only fire if the
    // due time is within the last 24h; otherwise skip forward.
    const stale = Date.now() - due.getTime() > STALE_MS;
    markFired(campaign);

    if (stale) {
      const message = `Skipped — the ${due.toLocaleString()} slot passed while the server was offline.`;
      console.log(`[scheduler] ${campaign.name}: ${message}`);
      campaignsStore.recordRun(campaign.id, { sent: null, error: message });
      continue;
    }
    try {
      const sent = await runCampaign(campaign);
      campaignsStore.recordRun(campaign.id, { sent });
    } catch (err) {
      console.error(`[scheduler] ${campaign.name} run failed:`, err.message);
      campaignsStore.recordRun(campaign.id, { sent: null, error: err.message });
    }
  }
}

function start() {
  if (timer) return;
  timer = setInterval(() => tick().catch((e) => console.error('[scheduler]', e.message)), CHECK_INTERVAL_MS);
  timer.unref && timer.unref();
}

module.exports = {
  start, tick, getNextRun, nextRunFor, nextRunAfter, describe, runCampaign,
  buildContext, dueTime, nthWeekdayOfMonth, parseRunAt,
};
