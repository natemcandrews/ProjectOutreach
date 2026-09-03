const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../data-dir');

const GROUPS_PATH = path.join(DATA_DIR, 'outreach-groups.json');

// A group is a named, reusable customer segment. Membership is:
//   (filter matches, when filter.enabled) ∪ memberIds − excludedIds
// so the filter does the bulk work and the two id lists are hand-tuned overrides.
const DEFAULT_FILTER = {
  enabled: true,
  statuses: [], // subset of 'overdue' | 'active' | 'never'; empty means any
  minDays: null, // days since last order, inclusive
  maxDays: null,
  emailContains: '',
  nameContains: '',
  requireEmail: true,
};

const STATUSES = ['overdue', 'active', 'never'];

function loadFile() {
  try {
    const raw = JSON.parse(fs.readFileSync(GROUPS_PATH, 'utf8'));
    return { groups: (raw.groups || []).map(normalize) };
  } catch {
    return { groups: [] };
  }
}

function save(store) {
  fs.writeFileSync(GROUPS_PATH, JSON.stringify(store, null, 2));
  return store;
}

// Fills in defaults so groups written by an older version keep working.
function normalize(group) {
  return {
    id: group.id,
    name: group.name || 'Untitled group',
    description: group.description || '',
    filter: { ...DEFAULT_FILTER, ...(group.filter || {}) },
    memberIds: group.memberIds || [],
    excludedIds: group.excludedIds || [],
    createdAt: group.createdAt || new Date().toISOString(),
    updatedAt: group.updatedAt || null,
  };
}

function list() {
  return loadFile().groups;
}

function get(id) {
  return list().find((g) => g.id === id) || null;
}

// Resolves several ids at once, skipping any that no longer exist.
function getMany(ids) {
  const wanted = new Set(ids || []);
  return list().filter((g) => wanted.has(g.id));
}

// URL-safe id derived from the name, with a numeric suffix if taken.
function makeId(name, taken) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'group';
  if (base === 'new') return makeId('group', taken);
  let id = base;
  let n = 2;
  while (taken.has(id)) id = `${base}-${n++}`;
  return id;
}

function create(fields) {
  const store = loadFile();
  const group = normalize({
    ...fields,
    id: makeId(fields.name, new Set(store.groups.map((g) => g.id))),
    createdAt: new Date().toISOString(),
  });
  store.groups.push(group);
  save(store);
  return group;
}

function update(id, fields) {
  const store = loadFile();
  const idx = store.groups.findIndex((g) => g.id === id);
  if (idx < 0) return null;
  // id and createdAt are never taken from the caller
  const merged = normalize({
    ...store.groups[idx],
    ...fields,
    id,
    createdAt: store.groups[idx].createdAt,
    updatedAt: new Date().toISOString(),
  });
  store.groups[idx] = merged;
  save(store);
  return merged;
}

function remove(id) {
  const store = loadFile();
  const before = store.groups.length;
  store.groups = store.groups.filter((g) => g.id !== id);
  if (store.groups.length !== before) save(store);
  return store.groups.length !== before;
}

// Pins a customer into or out of the group regardless of the filter.
// `kind` is 'member', 'excluded', or null to drop the override and let the
// filter decide again. The two lists are mutually exclusive by construction.
//
// Callers pass null when the filter already produces the outcome they want, so
// hand-tuning a group leaves no stale override behind when the filter changes.
function setOverride(groupId, customerId, kind) {
  const store = loadFile();
  const group = store.groups.find((g) => g.id === groupId);
  if (!group || !customerId) return null;
  group.memberIds = group.memberIds.filter((x) => x !== customerId);
  group.excludedIds = group.excludedIds.filter((x) => x !== customerId);
  if (kind === 'member') group.memberIds.push(customerId);
  if (kind === 'excluded') group.excludedIds.push(customerId);
  group.updatedAt = new Date().toISOString();
  save(store);
  return group;
}

module.exports = {
  list, get, getMany, create, update, remove,
  setOverride,
  DEFAULT_FILTER, STATUSES,
};
