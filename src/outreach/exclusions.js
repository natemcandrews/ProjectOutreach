const settingsStore = require('./settings');

// Single source of truth for exclusion checks.
// Returns a human-readable reason string, or null if the customer is not excluded.
function getExclusionReason(customer, exclusions) {
  if (!exclusions) return null;
  const byCustomer = (exclusions.customers || []).some((c) => c.id === customer.id);
  if (byCustomer) return 'customer excluded';

  const email = (customer.email || '').toLowerCase();
  if (email) {
    const pattern = (exclusions.patterns || []).find((p) => email.includes(p.toLowerCase()));
    if (pattern) return `email matches '${pattern}'`;
  }
  return null;
}

function addPattern(pattern) {
  const p = String(pattern || '').trim().toLowerCase();
  if (!p) return;
  const settings = settingsStore.load();
  if (!settings.exclusions.patterns.includes(p)) {
    settings.exclusions.patterns.push(p);
    settingsStore.save(settings);
  }
}

function removePattern(pattern) {
  const settings = settingsStore.load();
  settings.exclusions.patterns = settings.exclusions.patterns.filter((p) => p !== pattern);
  settingsStore.save(settings);
}

// Adds the customer if absent, removes if present.
function toggleCustomer(id, name) {
  const settings = settingsStore.load();
  const list = settings.exclusions.customers;
  const idx = list.findIndex((c) => c.id === id);
  if (idx >= 0) list.splice(idx, 1);
  else list.push({ id, name });
  settingsStore.save(settings);
}

function removeCustomer(id) {
  const settings = settingsStore.load();
  settings.exclusions.customers = settings.exclusions.customers.filter((c) => c.id !== id);
  settingsStore.save(settings);
}

module.exports = { getExclusionReason, addPattern, removePattern, toggleCustomer, removeCustomer };
