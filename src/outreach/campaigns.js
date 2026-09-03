const fs = require('fs');
const path = require('path');
const settingsStore = require('./settings');
const { DATA_DIR } = require('../data-dir');

const CAMPAIGNS_PATH = path.join(DATA_DIR, 'outreach-campaigns.json');

// The standing order-follow-up campaign. Always present, never deletable — its
// recipient rule is built in rather than group-driven (see audience.js).
const FOLLOW_UP_ID = 'follow-up';

const PROMO_TEMPLATE = {
  subject: '',
  body: ['Hi {{name}},', '', '', '', 'Thanks,', 'The team'].join('\n'),
};

// enabled  — the scheduler may fire this automatically. Sending by hand always works.
// schedule — 'none' never fires; 'monthly' is follow-up only; 'once' fires a single time.
function normalize(campaign) {
  const isFollowUp = campaign.id === FOLLOW_UP_ID;
  const fallbackTemplate = isFollowUp ? settingsStore.DEFAULT_TEMPLATE : PROMO_TEMPLATE;
  return {
    id: campaign.id,
    name: campaign.name || (isFollowUp ? 'Order follow-up' : 'Untitled campaign'),
    kind: isFollowUp ? 'followup' : 'promo',
    enabled: Boolean(campaign.enabled),
    template: {
      subject: campaign.template && campaign.template.subject != null ? campaign.template.subject : fallbackTemplate.subject,
      body: campaign.template && campaign.template.body != null ? campaign.template.body : fallbackTemplate.body,
    },
    includeCtas: campaign.includeCtas != null ? Boolean(campaign.includeCtas) : isFollowUp,
    audience: { groupIds: (campaign.audience && campaign.audience.groupIds) || [] },
    schedule: normalizeSchedule(campaign.schedule, isFollowUp),
    createdAt: campaign.createdAt || new Date().toISOString(),
    lastFiredAt: campaign.lastFiredAt || null,
    lastRunCount: campaign.lastRunCount != null ? campaign.lastRunCount : null,
    lastError: campaign.lastError || null,
  };
}

function normalizeSchedule(schedule, isFollowUp) {
  const s = schedule || {};
  if (s.type === 'monthly' && isFollowUp) {
    return {
      type: 'monthly',
      mode: s.mode === 'weekday' ? 'weekday' : 'dayOfMonth',
      dayOfMonth: Number(s.dayOfMonth) || 1,
      weekOrdinal: Number(s.weekOrdinal) || 1,
      dayOfWeek: Number.isInteger(Number(s.dayOfWeek)) ? Number(s.dayOfWeek) : 1,
      time: s.time || '09:00',
    };
  }
  // 'once' carries a local-time 'YYYY-MM-DDTHH:MM' string, as produced by
  // <input type="datetime-local">, plus the timestamp it actually fired at.
  if (s.type === 'once') {
    return { type: 'once', runAt: s.runAt || '', firedAt: s.firedAt || null };
  }
  return { type: 'none' };
}

// Seeded from settings the first time this runs — the follow-up campaign's
// template and schedule used to live at settings.template / settings.campaign.
function migrateFromSettings() {
  const settings = settingsStore.load();
  const old = settings.campaign;
  return normalize({
    id: FOLLOW_UP_ID,
    name: 'Order follow-up',
    template: settings.template,
    includeCtas: true,
    enabled: Boolean(old && old.enabled),
    schedule: old
      ? {
          type: 'monthly',
          mode: old.mode,
          dayOfMonth: old.dayOfMonth,
          weekOrdinal: old.weekOrdinal,
          dayOfWeek: old.dayOfWeek,
          time: old.time,
        }
      : { type: 'none' },
    createdAt: (old && old.createdAt) || new Date().toISOString(),
    lastFiredAt: (old && old.lastFiredAt) || null,
    lastRunCount: old ? old.lastRunCount : null,
  });
}

function loadFile() {
  let campaigns;
  try {
    campaigns = JSON.parse(fs.readFileSync(CAMPAIGNS_PATH, 'utf8')).campaigns.map(normalize);
  } catch {
    campaigns = [migrateFromSettings()];
    save({ campaigns });
    return { campaigns };
  }
  // Self-heal a hand-deleted follow-up entry rather than leaving the app campaign-less.
  if (!campaigns.some((c) => c.id === FOLLOW_UP_ID)) {
    campaigns.unshift(migrateFromSettings());
    save({ campaigns });
  }
  return { campaigns };
}

function save(store) {
  fs.writeFileSync(CAMPAIGNS_PATH, JSON.stringify(store, null, 2));
  return store;
}

function list() {
  // Follow-up first, then newest promos first.
  return loadFile().campaigns.sort((a, b) => {
    if (a.id === FOLLOW_UP_ID) return -1;
    if (b.id === FOLLOW_UP_ID) return 1;
    return (b.createdAt || '').localeCompare(a.createdAt || '');
  });
}

function get(id) {
  return list().find((c) => c.id === id) || null;
}

function makeId(name, taken) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'campaign';
  // 'new' and 'follow-up' are route/identity reserved
  if (base === 'new' || base === FOLLOW_UP_ID) return makeId(`${base}-campaign`, taken);
  let id = base;
  let n = 2;
  while (taken.has(id)) id = `${base}-${n++}`;
  return id;
}

// Always creates a promo — there is exactly one follow-up campaign and it is seeded.
function create(fields) {
  const store = loadFile();
  const campaign = normalize({
    ...fields,
    id: makeId(fields.name, new Set(store.campaigns.map((c) => c.id))),
    createdAt: new Date().toISOString(),
  });
  store.campaigns.push(campaign);
  save(store);
  return campaign;
}

function update(id, fields) {
  const store = loadFile();
  const idx = store.campaigns.findIndex((c) => c.id === id);
  if (idx < 0) return null;
  const prev = store.campaigns[idx];
  const merged = normalize({
    ...prev,
    ...fields,
    // identity and run history are never taken from a form
    id,
    createdAt: prev.createdAt,
    lastFiredAt: prev.lastFiredAt,
    lastRunCount: prev.lastRunCount,
  });
  store.campaigns[idx] = merged;
  save(store);
  return merged;
}

function remove(id) {
  if (id === FOLLOW_UP_ID) return false;
  const store = loadFile();
  const before = store.campaigns.length;
  store.campaigns = store.campaigns.filter((c) => c.id !== id);
  if (store.campaigns.length !== before) save(store);
  return store.campaigns.length !== before;
}

function setEnabled(id, enabled) {
  const store = loadFile();
  const campaign = store.campaigns.find((c) => c.id === id);
  if (!campaign) return null;
  campaign.enabled = Boolean(enabled);
  save(store);
  return campaign;
}

// Re-reads before writing so a concurrent edit to another campaign isn't lost.
function patch(id, fields) {
  const store = loadFile();
  const campaign = store.campaigns.find((c) => c.id === id);
  if (!campaign) return null;
  Object.assign(campaign, fields);
  save(store);
  return campaign;
}

function recordRun(id, { sent, error }) {
  return patch(id, {
    lastRunCount: sent != null ? sent : null,
    lastError: error || null,
  });
}

module.exports = {
  list, get, create, update, remove, setEnabled, patch, recordRun,
  FOLLOW_UP_ID, PROMO_TEMPLATE,
};
