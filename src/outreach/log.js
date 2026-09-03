const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../data-dir');

const LOG_PATH = path.join(DATA_DIR, 'outreach-log.json');

// Log shape: { sends: [{customerId, name, email, sentAt, campaignType}],
//              responses: [{customerId, email, respondedAt, kind, source, messageId?}] }
// Older versions stored a bare array of sends.
function loadLog() {
  try {
    const raw = JSON.parse(fs.readFileSync(LOG_PATH, 'utf8'));
    if (Array.isArray(raw)) return { sends: raw, responses: [] };
    return { sends: raw.sends || [], responses: raw.responses || [] };
  } catch {
    return { sends: [], responses: [] };
  }
}

function saveLog(log) {
  fs.writeFileSync(LOG_PATH, JSON.stringify(log, null, 2));
}

function appendSends(entries) {
  const log = loadLog();
  log.sends.push(...entries);
  saveLog(log);
}

function appendResponses(entries) {
  const log = loadLog();
  log.responses.push(...entries);
  saveLog(log);
}

// Map of customerId -> most recent sentAt (ISO string)
function getLastContacted() {
  const map = {};
  for (const entry of loadLog().sends) {
    if (!map[entry.customerId] || entry.sentAt > map[entry.customerId]) {
      map[entry.customerId] = entry.sentAt;
    }
  }
  return map;
}

// Map of customerId -> most recent respondedAt (ISO string)
function getLastResponded() {
  const map = {};
  for (const entry of loadLog().responses) {
    if (!map[entry.customerId] || entry.respondedAt > map[entry.customerId]) {
      map[entry.customerId] = entry.respondedAt;
    }
  }
  return map;
}

// Follow-up state for an overdue customer, from persisted send/response history:
//   'responded' — replied to outreach and hasn't ordered since (human takes over)
//   'emailed'   — outreach sent within cooldownDays, awaiting reply
//   null        — genuinely needs follow-up
function followUpState(customer, lastContacted, lastResponded, cooldownDays) {
  const responded = lastResponded[customer.id];
  if (responded && (!customer.lastOrderDate || responded.slice(0, 10) > customer.lastOrderDate)) {
    return 'responded';
  }
  const contacted = lastContacted[customer.id];
  const cooldownMs = (Number(cooldownDays) || 0) * 86400000;
  if (contacted && Date.now() - new Date(contacted).getTime() < cooldownMs) {
    return 'emailed';
  }
  return null;
}

module.exports = { loadLog, saveLog, appendSends, appendResponses, getLastContacted, getLastResponded, followUpState };
