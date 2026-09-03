const groupsStore = require('./groups');
const exclusions = require('./exclusions');
const outreachLog = require('./log');

// Who a campaign sends to. This is the single source of truth — the dashboard
// draft screen and the scheduler both go through resolveRecipients() so a
// preview can never disagree with what actually gets sent.

// ---------- group membership ----------

function contains(haystack, needle) {
  const n = String(needle || '').trim().toLowerCase();
  if (!n) return true;
  return String(haystack || '').toLowerCase().includes(n);
}

// Pure predicate over a group's filter rules.
function matchesFilter(customer, filter) {
  if (!filter) return false;
  if (filter.requireEmail && !customer.email) return false;
  if (filter.statuses && filter.statuses.length && !filter.statuses.includes(customer.status)) return false;

  // A day range only ever matches customers who have ordered — a customer with
  // no orders has no "days since", so they fall outside any numeric window.
  const days = customer.daysSinceOrder;
  const min = filter.minDays == null || filter.minDays === '' ? null : Number(filter.minDays);
  const max = filter.maxDays == null || filter.maxDays === '' ? null : Number(filter.maxDays);
  if (min != null || max != null) {
    if (days == null) return false;
    if (min != null && days < min) return false;
    if (max != null && days > max) return false;
  }

  if (!contains(customer.email, filter.emailContains)) return false;
  if (!contains(customer.displayName, filter.nameContains)) return false;
  return true;
}

// (filter matches, when enabled) ∪ memberIds − excludedIds
function resolveGroup(group, customers) {
  if (!group) return [];
  const members = new Set(group.memberIds || []);
  const excluded = new Set(group.excludedIds || []);
  return customers.filter((c) => {
    if (excluded.has(c.id)) return false;
    if (members.has(c.id)) return true;
    return Boolean(group.filter && group.filter.enabled) && matchesFilter(c, group.filter);
  });
}

// Union of several groups, in the order `customers` was given.
function resolveGroups(groupIds, customers) {
  const groups = groupsStore.getMany(groupIds);
  if (!groups.length) return [];
  const ids = new Set();
  for (const group of groups) {
    for (const c of resolveGroup(group, customers)) ids.add(c.id);
  }
  return customers.filter((c) => ids.has(c.id));
}

// ---------- campaign recipients ----------

// The pool a campaign draws from, before deliverability and suppression rules:
//   followup — every overdue customer, narrowed to the chosen groups if any
//   promo    — only the chosen groups (no groups means no recipients, not everyone)
function audiencePool(campaign, customers) {
  const groupIds = (campaign.audience && campaign.audience.groupIds) || [];
  if (campaign.kind === 'followup') {
    const overdue = customers.filter((c) => c.status === 'overdue');
    if (!groupIds.length) return overdue;
    const narrowed = new Set(resolveGroups(groupIds, customers).map((c) => c.id));
    return overdue.filter((c) => narrowed.has(c.id));
  }
  return resolveGroups(groupIds, customers);
}

// ctx: { customers, settings, lastContacted, lastResponded }
//
// Returns the pool split four ways:
//   eligible    — send to these now; what the scheduler uses
//   candidates  — eligible plus cooldown/responded holds, each flagged, so the
//                 draft screen can list them pre-unchecked instead of hiding them
//   excluded    — dropped by the global exclusion list, with the reason
//   unreachable — in the audience but has no email address
//
// Promos deliberately skip cooldown and "already responded": a promo is a
// different conversation from an overdue nudge. They still honor exclusions.
function resolveRecipients(campaign, ctx) {
  const { customers, settings } = ctx;
  const lastContacted = ctx.lastContacted || {};
  const lastResponded = ctx.lastResponded || {};
  const cooldownMs = (Number(settings.cooldownDays) || 0) * 86400000;
  const applyCooldown = campaign.kind === 'followup';
  const now = Date.now();

  const excluded = [];
  const unreachable = [];
  const candidates = [];

  for (const customer of audiencePool(campaign, customers)) {
    const reason = exclusions.getExclusionReason(customer, settings.exclusions);
    if (reason) {
      excluded.push({ ...customer, reason });
      continue;
    }
    if (!customer.email) {
      unreachable.push(customer);
      continue;
    }
    const contacted = lastContacted[customer.id] || null;
    const responded =
      applyCooldown &&
      outreachLog.followUpState(customer, lastContacted, lastResponded, settings.cooldownDays) === 'responded';
    const inCooldown =
      applyCooldown && (responded || Boolean(contacted && now - new Date(contacted).getTime() < cooldownMs));
    candidates.push({ ...customer, lastContacted: contacted, responded, inCooldown });
  }

  // Oldest orders first — the customers most overdue for a nudge lead the list.
  candidates.sort((a, b) => (a.lastOrderDate || '').localeCompare(b.lastOrderDate || ''));

  return {
    eligible: candidates.filter((c) => !c.inCooldown),
    candidates,
    excluded,
    unreachable,
  };
}

// Short human summary of a campaign's audience for the campaign list.
function describeAudience(campaign) {
  const groupIds = (campaign.audience && campaign.audience.groupIds) || [];
  const names = groupsStore.getMany(groupIds).map((g) => g.name);
  if (campaign.kind === 'followup') {
    return names.length ? `Overdue customers in ${names.join(', ')}` : 'All overdue customers';
  }
  return names.length ? names.join(', ') : 'No groups selected';
}

module.exports = {
  matchesFilter, resolveGroup, resolveGroups,
  audiencePool, resolveRecipients, describeAudience,
};
