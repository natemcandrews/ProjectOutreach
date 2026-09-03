const fs = require('fs');
const path = require('path');
const { DEFAULT_OVERDUE_DAYS } = require('../qbo/api');
const { DATA_DIR } = require('../data-dir');

const SETTINGS_PATH = path.join(DATA_DIR, 'outreach-settings.json');

const DEFAULT_TEMPLATE = {
  subject: 'We miss you, {{name}} — time to restock?',
  body: [
    'Hi {{name}},',
    '',
    "It's been a while since your last order with us ({{lastOrderDate}} — {{daysSince}} days ago), and we wanted to check in.",
    '',
    'If you’re ready to restock, or if your needs have changed and you’d like to talk through options, just use one of the buttons below — it only takes a click.',
    '',
    'Thanks,',
    'The team',
  ].join('\n'),
};

const DEFAULTS = {
  outreachEmail: '',
  smtp: { host: '', port: 587, secure: false, user: '', pass: '' },
  imap: { host: '', port: 993 }, // inbox scanning for responses; reuses smtp.user/pass
  template: DEFAULT_TEMPLATE,
  cooldownDays: 30,
  overdueDays: DEFAULT_OVERDUE_DAYS, // days without an order before a customer counts as overdue
  // campaign runs monthly; mode 'dayOfMonth' uses dayOfMonth (1–28), mode 'weekday' uses
  // weekOrdinal (1–4, or -1 for last) + dayOfWeek (0=Sunday) — e.g. the first Monday.
  campaign: null, // { mode: 'dayOfMonth'|'weekday', dayOfMonth: 1, weekOrdinal: 1, dayOfWeek: 1, time: 'HH:MM', enabled: true, createdAt: ISO, lastFiredAt: ISO|null, lastRunCount: number|null }
  exclusions: { patterns: [], customers: [] }, // patterns: lowercase substrings matched against email; customers: [{ id, name }]
};

function load() {
  try {
    const stored = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
    return {
      ...DEFAULTS,
      ...stored,
      smtp: { ...DEFAULTS.smtp, ...(stored.smtp || {}) },
      imap: { ...DEFAULTS.imap, ...(stored.imap || {}) },
      template: { ...DEFAULT_TEMPLATE, ...(stored.template || {}) },
      exclusions: {
        patterns: (stored.exclusions && stored.exclusions.patterns) || [],
        customers: (stored.exclusions && stored.exclusions.customers) || [],
      },
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function save(settings) {
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2));
  return settings;
}

// True once the minimum needed to send mail is present
function isConfigured(settings) {
  const s = settings || load();
  return Boolean(s.outreachEmail && s.smtp.host && s.smtp.user && s.smtp.pass);
}

// Sanitized overdue threshold — never returns 0/NaN, which would mark everyone overdue.
function overdueDays(settings) {
  const n = Number((settings || load()).overdueDays);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_OVERDUE_DAYS;
}

module.exports = { load, save, isConfigured, overdueDays, DEFAULT_TEMPLATE, DEFAULT_OVERDUE_DAYS };
