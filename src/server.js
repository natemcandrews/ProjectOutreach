require('dotenv').config();
const path = require('path');
const express = require('express');
const auth = require('./qbo/auth');
const api = require('./qbo/api');
const settingsStore = require('./outreach/settings');
const campaignsStore = require('./outreach/campaigns');
const groupsStore = require('./outreach/groups');
const audience = require('./outreach/audience');
const mailer = require('./outreach/mailer');
const scheduler = require('./outreach/scheduler');
const exclusions = require('./outreach/exclusions');
const analytics = require('./outreach/analytics');
const responses = require('./outreach/responses');
const outreachLog = require('./outreach/log');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(express.urlencoded({ extended: true }));

// Simple in-memory cache so page reloads don't hammer the QBO API
const CACHE_TTL_MS = 5 * 60 * 1000;
let cache = { data: null, fetchedAt: 0 };

async function getCustomerData(session, forceRefresh = false) {
  if (forceRefresh || !cache.data || Date.now() - cache.fetchedAt > CACHE_TTL_MS) {
    cache = {
      data: await api.getCustomerFollowUpData(session.client, session.realmId),
      fetchedAt: Date.now(),
    };
  }
  // Statuses are derived on read, so changing the overdue threshold in settings
  // takes effect immediately instead of waiting on a fresh QBO fetch.
  return api.applyStatus(cache.data, settingsStore.overdueDays());
}

function renderQboError(res, err) {
  const fault = err.authResponse && err.authResponse.json && err.authResponse.json.Fault;
  console.error('QBO error:', err.originalMessage || err.message, fault || '');
  res.status(500).render('error', {
    message: err.originalMessage || err.message,
    detail: fault ? JSON.stringify(fault, null, 2) : '',
  });
}

function flashFromQuery(req) {
  if (req.query.saved) return { ok: true, message: 'Saved.' };
  if (req.query.created) return { ok: true, message: 'Created.' };
  if (req.query.deleted) return { ok: true, message: 'Deleted.' };
  if (req.query.test === 'ok') return { ok: true, message: 'Saved and test email sent — check the outreach inbox.' };
  if (req.query.error) return { ok: false, message: req.query.error };
  return null;
}

const errorRedirect = (to, message) => `${to}?error=${encodeURIComponent(message)}`;

// ---------- health ----------

// Cheap liveness probe — deliberately does not touch QBO, SMTP or disk.
app.get('/healthz', (req, res) => res.json({ ok: true, uptime: process.uptime() }));

// ---------- dashboard ----------

app.get('/', async (req, res) => {
  const session = await auth.getValidClient();
  if (!session) {
    return res.render('connect');
  }

  try {
    const data = await getCustomerData(session, req.query.refresh === '1');
    const lastContacted = mailer.getLastContacted();
    const lastResponded = outreachLog.getLastResponded();
    const settings = settingsStore.load();

    // Follow-up priority: never-ordered and oldest orders first
    const customers = [...data.customers]
      .map((c) => ({
        ...c,
        lastContacted: lastContacted[c.id] || null,
        exclusionReason: exclusions.getExclusionReason(c, settings.exclusions),
        explicitlyExcluded: settings.exclusions.customers.some((x) => x.id === c.id),
        followUp:
          c.status === 'overdue'
            ? outreachLog.followUpState(c, lastContacted, lastResponded, settings.cooldownDays)
            : null,
      }))
      .sort((a, b) => {
        if (a.lastOrderDate === b.lastOrderDate) return a.displayName.localeCompare(b.displayName);
        if (!a.lastOrderDate) return -1;
        if (!b.lastOrderDate) return 1;
        return a.lastOrderDate.localeCompare(b.lastOrderDate);
      });

    const summary = {
      total: customers.length,
      overdue: customers.filter((c) => c.status === 'overdue' && !c.followUp).length,
      contacted: customers.filter((c) => c.followUp).length,
      responded: customers.filter((c) => c.followUp === 'responded').length,
      never: customers.filter((c) => c.status === 'never').length,
      active: customers.filter((c) => c.status === 'active').length,
    };

    res.render('dashboard', {
      customers,
      summary,
      overdueDays: settingsStore.overdueDays(settings),
      fetchedAt: new Date(cache.fetchedAt).toLocaleString(),
      outreachConfigured: settingsStore.isConfigured(settings),
      upcoming: scheduler.getNextRun().map((e) => ({ name: e.campaign.name, at: e.at.toLocaleString() })),
    });
  } catch (err) {
    if (err.authResponse && err.authResponse.response && err.authResponse.response.status === 401) {
      auth.disconnect();
      return res.redirect('/connect');
    }
    renderQboError(res, err);
  }
});

// ---------- QuickBooks OAuth ----------

app.get('/connect', (req, res) => {
  res.redirect(auth.getAuthorizeUri());
});

app.get('/callback', async (req, res) => {
  try {
    await auth.handleCallback(req.url);
    cache = { data: null, fetchedAt: 0 };
    res.redirect('/');
  } catch (err) {
    console.error('OAuth callback error:', err.originalMessage || err.message);
    res.status(500).render('error', {
      message: 'Failed to connect to QuickBooks: ' + (err.originalMessage || err.message),
      detail: '',
    });
  }
});

app.get('/disconnect', (req, res) => {
  auth.disconnect();
  cache = { data: null, fetchedAt: 0 };
  res.redirect('/');
});

// ---------- outreach settings ----------

app.get('/settings', (req, res) => {
  const settings = settingsStore.load();
  res.render('settings', {
    settings,
    hasPassword: Boolean(settings.smtp.pass),
    flash: flashFromQuery(req),
  });
});

// Note: email wording and schedules live on campaigns now, not here — saving
// settings must never touch them.
function applySettingsForm(body) {
  const settings = settingsStore.load();
  settings.outreachEmail = (body.outreachEmail || '').trim();
  settings.smtp.host = (body.smtpHost || '').trim();
  settings.smtp.port = Number(body.smtpPort) || 587;
  settings.smtp.secure = Boolean(body.smtpSecure);
  settings.smtp.user = (body.smtpUser || '').trim();
  settings.imap.host = (body.imapHost || '').trim();
  settings.imap.port = Number(body.imapPort) || 993;
  if (body.smtpPass) settings.smtp.pass = body.smtpPass; // blank = keep existing
  settings.cooldownDays = Math.max(0, Number(body.cooldownDays) || 0);
  settings.overdueDays = Math.max(1, Number(body.overdueDays) || settingsStore.DEFAULT_OVERDUE_DAYS);
  return settingsStore.save(settings);
}

app.post('/settings', (req, res) => {
  applySettingsForm(req.body);
  res.redirect('/settings?saved=1');
});

app.post('/settings/test', async (req, res) => {
  const settings = applySettingsForm(req.body);
  try {
    if (!settingsStore.isConfigured(settings)) {
      throw new Error('Fill in the outreach address and SMTP host/username/password first.');
    }
    await mailer.sendTestEmail(settings, campaignsStore.get(campaignsStore.FOLLOW_UP_ID));
    res.redirect('/settings?test=ok');
  } catch (err) {
    res.redirect(errorRedirect('/settings', 'Test failed: ' + err.message));
  }
});

// ---------- campaigns ----------

// Parses the campaign editor form. `kind` decides which schedule types are
// offered — only the standing follow-up campaign recurs monthly.
function campaignFromForm(body, kind, prevSchedule) {
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  let schedule = { type: 'none' };

  if (body.scheduleType === 'monthly' && kind === 'followup') {
    schedule = {
      type: 'monthly',
      mode: body.scheduleMode === 'weekday' ? 'weekday' : 'dayOfMonth',
      dayOfMonth: Math.min(Math.max(num(body.scheduleDayOfMonth, 1), 1), 28),
      weekOrdinal: num(body.scheduleWeekOrdinal, 1),
      dayOfWeek: num(body.scheduleDayOfWeek, 1),
      time: body.scheduleTime || '09:00',
    };
  } else if (body.scheduleType === 'once') {
    const runAt = (body.scheduleRunAt || '').trim();
    // Re-saving without moving the date keeps it "already sent" — only a new
    // date arms the one-off again.
    const unchanged = prevSchedule && prevSchedule.type === 'once' && prevSchedule.runAt === runAt;
    schedule = { type: 'once', runAt, firedAt: unchanged ? prevSchedule.firedAt : null };
  }

  return {
    name: (body.name || '').trim() || 'Untitled campaign',
    enabled: Boolean(body.enabled),
    template: {
      subject: body.templateSubject || '',
      body: body.templateBody || '',
    },
    includeCtas: Boolean(body.includeCtas),
    audience: { groupIds: [].concat(body.groupIds || []) },
    schedule,
  };
}

// Renders the campaign email against a real recipient where possible, so the
// preview shows the placeholders filled with actual data.
function previewFor(campaign, sample, settings) {
  const customer = sample || {
    id: 'sample',
    displayName: 'Sample Customer',
    email: settings.outreachEmail,
    lastOrderDate: '2026-01-15',
    daysSinceOrder: 187,
  };
  return {
    customerName: customer.displayName,
    ...mailer.renderEmail(campaign.template, customer, settings.outreachEmail, {
      includeCtas: campaign.includeCtas,
    }),
  };
}

app.get('/campaigns', (req, res) => {
  const sendCounts = {};
  for (const send of outreachLog.loadLog().sends) {
    const id = send.campaignId || campaignsStore.FOLLOW_UP_ID;
    sendCounts[id] = (sendCounts[id] || 0) + 1;
  }
  const campaigns = campaignsStore.list().map((c) => {
    const next = scheduler.nextRunFor(c);
    return {
      ...c,
      audienceSummary: audience.describeAudience(c),
      scheduleSummary: scheduler.describe(c),
      nextRun: next ? next.toLocaleString() : null,
      sendCount: sendCounts[c.id] || 0,
    };
  });
  res.render('campaigns', {
    campaigns,
    outreachConfigured: settingsStore.isConfigured(),
    flash: flashFromQuery(req),
  });
});

// Group match counts need live customer data; without a QBO session they show
// as zero rather than blocking the editor.
async function groupsWithCounts(session) {
  const groups = groupsStore.list();
  if (!groups.length) return [];
  let customers = [];
  try {
    if (session) customers = (await getCustomerData(session)).customers;
  } catch {
    customers = [];
  }
  return groups.map((g) => ({ ...g, matchCount: audience.resolveGroup(g, customers).length }));
}

app.get('/campaigns/new', async (req, res) => {
  const session = await auth.getValidClient();
  res.render('campaign', {
    campaign: {
      id: '',
      name: '',
      kind: 'promo',
      enabled: false,
      template: campaignsStore.PROMO_TEMPLATE,
      includeCtas: false,
      audience: { groupIds: [] },
      schedule: { type: 'none' },
    },
    groups: await groupsWithCounts(session),
    preview: null,
    scheduleSummary: 'Manual sends only',
    nextRun: null,
    isNew: true,
    flash: flashFromQuery(req),
  });
});

app.post('/campaigns', (req, res) => {
  const campaign = campaignsStore.create(campaignFromForm(req.body, 'promo', null));
  res.redirect(`/campaigns/${campaign.id}?created=1`);
});

app.get('/campaigns/:id', async (req, res) => {
  const campaign = campaignsStore.get(req.params.id);
  if (!campaign) return res.redirect(errorRedirect('/campaigns', 'That campaign no longer exists.'));

  const session = await auth.getValidClient();
  const settings = settingsStore.load();
  let sample = null;
  try {
    if (session) {
      const { customers } = await getCustomerData(session);
      const { candidates } = audience.resolveRecipients(campaign, scheduler.buildContext(customers, settings));
      sample = candidates[0] || customers[0] || null;
    }
  } catch {
    sample = null; // a QBO hiccup shouldn't block editing the wording
  }

  const next = scheduler.nextRunFor(campaign);
  res.render('campaign', {
    campaign,
    groups: await groupsWithCounts(session),
    preview: previewFor(campaign, sample, settings),
    scheduleSummary: scheduler.describe(campaign),
    nextRun: next ? next.toLocaleString() : null,
    isNew: false,
    flash: flashFromQuery(req),
  });
});

app.post('/campaigns/:id', (req, res) => {
  const campaign = campaignsStore.get(req.params.id);
  if (!campaign) return res.redirect(errorRedirect('/campaigns', 'That campaign no longer exists.'));
  campaignsStore.update(campaign.id, campaignFromForm(req.body, campaign.kind, campaign.schedule));
  res.redirect(`/campaigns/${campaign.id}?saved=1`);
});

app.post('/campaigns/:id/toggle', (req, res) => {
  const campaign = campaignsStore.get(req.params.id);
  if (campaign) campaignsStore.setEnabled(campaign.id, !campaign.enabled);
  res.redirect('/campaigns');
});

app.post('/campaigns/:id/delete', (req, res) => {
  if (!campaignsStore.remove(req.params.id)) {
    return res.redirect(errorRedirect('/campaigns', 'The order follow-up campaign can\'t be deleted — pause it instead.'));
  }
  res.redirect('/campaigns?deleted=1');
});

app.post('/campaigns/:id/test', async (req, res) => {
  const campaign = campaignsStore.get(req.params.id);
  if (!campaign) return res.redirect(errorRedirect('/campaigns', 'That campaign no longer exists.'));
  const saved = campaignsStore.update(campaign.id, campaignFromForm(req.body, campaign.kind, campaign.schedule));
  const to = `/campaigns/${campaign.id}`;
  try {
    const settings = settingsStore.load();
    if (!settingsStore.isConfigured(settings)) {
      throw new Error('Fill in the outreach address and SMTP details in Settings first.');
    }
    await mailer.sendTestEmail(settings, saved);
    res.redirect(`${to}?test=ok`);
  } catch (err) {
    res.redirect(errorRedirect(to, 'Test failed: ' + err.message));
  }
});

app.get('/campaigns/:id/draft', async (req, res) => {
  const session = await auth.getValidClient();
  if (!session) return res.redirect('/');
  const campaign = campaignsStore.get(req.params.id);
  if (!campaign) return res.redirect(errorRedirect('/campaigns', 'That campaign no longer exists.'));

  const settings = settingsStore.load();
  if (!settingsStore.isConfigured(settings)) return res.redirect('/settings');

  try {
    const { customers } = await getCustomerData(session);
    const resolved = audience.resolveRecipients(campaign, scheduler.buildContext(customers, settings));
    const sample = resolved.eligible[0] || resolved.candidates[0];

    res.render('draft', {
      campaign,
      candidates: resolved.candidates,
      excluded: resolved.excluded,
      unreachable: resolved.unreachable,
      cooldownDays: settings.cooldownDays,
      preview: sample ? previewFor(campaign, sample, settings) : null,
    });
  } catch (err) {
    renderQboError(res, err);
  }
});

app.post('/campaigns/:id/send', async (req, res) => {
  const session = await auth.getValidClient();
  if (!session) return res.redirect('/');
  const campaign = campaignsStore.get(req.params.id);
  if (!campaign) return res.redirect(errorRedirect('/campaigns', 'That campaign no longer exists.'));

  try {
    const ids = new Set([].concat(req.body.ids || []));
    if (!ids.size) return res.redirect(`/campaigns/${campaign.id}/draft`);

    // Defense-in-depth: re-resolve the audience and intersect, so a posted id
    // can never reach an excluded customer or one outside the campaign.
    const { customers } = await getCustomerData(session);
    const { candidates } = audience.resolveRecipients(campaign, scheduler.buildContext(customers));
    const targets = candidates.filter((c) => ids.has(c.id));

    const results = await mailer.sendBatch(targets, campaign);
    res.render('sent', { results });
  } catch (err) {
    res.status(500).render('error', { message: err.message, detail: '' });
  }
});

// The follow-up draft screen used to live here.
app.get('/outreach/draft', (req, res) => res.redirect(`/campaigns/${campaignsStore.FOLLOW_UP_ID}/draft`));

// ---------- customer groups ----------

// `withMembers` is only for the create form, which carries its hand-picked
// customers as checkboxes. The edit form has no such inputs — membership there
// goes through /groups/:id/membership — so reading them on update would wipe
// every override the group already has.
function groupFromForm(body, { withMembers = false } = {}) {
  const num = (v) => {
    const s = String(v == null ? '' : v).trim();
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  };
  const statuses = [].concat(body.statuses || []).filter((s) => groupsStore.STATUSES.includes(s));
  return {
    name: (body.name || '').trim() || 'Untitled group',
    description: (body.description || '').trim(),
    filter: {
      enabled: Boolean(body.filterEnabled),
      statuses,
      minDays: num(body.minDays),
      maxDays: num(body.maxDays),
      emailContains: (body.emailContains || '').trim(),
      nameContains: (body.nameContains || '').trim(),
      requireEmail: Boolean(body.requireEmail),
    },
    ...(withMembers ? { memberIds: [].concat(body.memberIds || []).map(String) } : {}),
  };
}

// Plain-language version of a group's rules for the list screen.
function describeRules(group) {
  const f = group.filter;
  if (!f.enabled) return 'Hand-picked only';
  const parts = [];
  if (f.statuses.length) parts.push(f.statuses.join(' or '));
  if (f.minDays != null && f.maxDays != null) parts.push(`${f.minDays}–${f.maxDays} days since order`);
  else if (f.minDays != null) parts.push(`${f.minDays}+ days since order`);
  else if (f.maxDays != null) parts.push(`up to ${f.maxDays} days since order`);
  if (f.emailContains) parts.push(`email contains "${f.emailContains}"`);
  if (f.nameContains) parts.push(`name contains "${f.nameContains}"`);
  if (!parts.length) parts.push('all customers');
  if (f.requireEmail) parts.push('with an email address');
  return parts.join(', ');
}

app.get('/groups', async (req, res) => {
  const session = await auth.getValidClient();
  const campaigns = campaignsStore.list();
  const groups = (await groupsWithCounts(session)).map((g) => ({
    ...g,
    ruleSummary: describeRules(g),
    usedBy: campaigns.filter((c) => c.audience.groupIds.includes(g.id)).map((c) => c.name),
  }));
  res.render('groups', { groups, flash: flashFromQuery(req) });
});

app.get('/groups/new', async (req, res) => {
  const session = await auth.getValidClient();
  if (!session) return res.redirect('/');

  // A failed fetch only costs the picker — the rules alone still make a group,
  // so fall through to an empty list rather than an error page.
  let rows = [];
  try {
    const { customers } = await getCustomerData(session);
    rows = customers
      .map((c) => ({ ...c, inGroup: false, override: '' }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  } catch (err) {
    console.error('QBO error loading customers for new group:', err.originalMessage || err.message);
  }

  res.render('group', {
    group: { id: '', name: '', description: '', filter: groupsStore.DEFAULT_FILTER, memberIds: [], excludedIds: [] },
    customers: rows,
    memberCount: 0,
    isNew: true,
    flash: flashFromQuery(req),
  });
});

app.post('/groups', async (req, res) => {
  const fields = groupFromForm(req.body, { withMembers: true });

  // Same rule as /groups/:id/membership: an override is only worth storing when
  // the filter wouldn't have picked that customer anyway. If the lookup fails we
  // keep every pick — a redundant override still resolves to the right members.
  if (fields.memberIds.length) {
    try {
      const session = await auth.getValidClient();
      if (session) {
        const { customers } = await getCustomerData(session);
        const byId = new Map(customers.map((c) => [c.id, c]));
        fields.memberIds = fields.memberIds.filter((id) => {
          const customer = byId.get(id);
          if (!customer) return false;
          return !(fields.filter.enabled && audience.matchesFilter(customer, fields.filter));
        });
      }
    } catch (err) {
      console.error('QBO error resolving hand-picked members:', err.originalMessage || err.message);
    }
  }

  const group = groupsStore.create(fields);
  res.redirect(`/groups/${group.id}?created=1`);
});

app.get('/groups/:id', async (req, res) => {
  const session = await auth.getValidClient();
  if (!session) return res.redirect('/');
  const group = groupsStore.get(req.params.id);
  if (!group) return res.redirect(errorRedirect('/groups', 'That group no longer exists.'));

  try {
    const { customers } = await getCustomerData(session);
    const members = new Set(group.memberIds);
    const excludedIds = new Set(group.excludedIds);
    const inGroup = new Set(audience.resolveGroup(group, customers).map((c) => c.id));

    const rows = customers
      .map((c) => ({
        ...c,
        inGroup: inGroup.has(c.id),
        override: members.has(c.id) ? 'member' : excludedIds.has(c.id) ? 'excluded' : '',
      }))
      .sort((a, b) => {
        if (a.inGroup !== b.inGroup) return a.inGroup ? -1 : 1;
        return a.displayName.localeCompare(b.displayName);
      });

    res.render('group', {
      group,
      customers: rows,
      memberCount: inGroup.size,
      isNew: false,
      flash: flashFromQuery(req),
    });
  } catch (err) {
    renderQboError(res, err);
  }
});

app.post('/groups/:id', (req, res) => {
  const group = groupsStore.get(req.params.id);
  if (!group) return res.redirect(errorRedirect('/groups', 'That group no longer exists.'));
  groupsStore.update(group.id, groupFromForm(req.body));
  res.redirect(`/groups/${group.id}?saved=1`);
});

app.post('/groups/:id/delete', (req, res) => {
  groupsStore.remove(req.params.id);
  res.redirect('/groups?deleted=1');
});

// Add/remove a single customer. An override is only stored when the rules
// disagree with what was asked for, so hand-tuning leaves nothing stale behind
// when the rules later change.
app.post('/groups/:id/membership', async (req, res) => {
  const group = groupsStore.get(req.params.id);
  const customerId = req.body.customerId;
  if (!group || !customerId) return res.redirect('/groups');
  const to = `/groups/${group.id}`;

  const session = await auth.getValidClient();
  if (!session) return res.redirect('/');

  try {
    const { customers } = await getCustomerData(session);
    const customer = customers.find((c) => c.id === customerId);
    if (!customer) return res.redirect(to);

    const matched = Boolean(group.filter.enabled) && audience.matchesFilter(customer, group.filter);
    const wantIn = req.body.op === 'add';
    groupsStore.setOverride(group.id, customerId, matched === wantIn ? null : wantIn ? 'member' : 'excluded');
    res.redirect(to);
  } catch (err) {
    res.redirect(errorRedirect(to, err.message));
  }
});

// ---------- analytics ----------

const fmtUsd = (n) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

app.get('/analytics', async (req, res) => {
  const session = await auth.getValidClient();
  if (!session) return res.redirect('/');

  try {
    const settings = settingsStore.load();
    await responses.scanIfDue(settings); // auto-scan, throttled, never throws

    const campaigns = campaignsStore.list();
    const selectedCampaign =
      req.query.campaign && (req.query.campaign === 'all' || campaigns.some((c) => c.id === req.query.campaign))
        ? req.query.campaign
        : campaignsStore.FOLLOW_UP_ID;

    const data = await getCustomerData(session);
    const result = analytics.computeAnalytics(
      data.customers,
      data.invoices,
      outreachLog.loadLog(),
      selectedCampaign
    );

    let flash = null;
    if (req.query.scan === 'ok') flash = { ok: true, message: req.query.msg || 'Inbox checked.' };
    if (req.query.error) flash = { ok: false, message: req.query.error };

    res.render('analytics', {
      ...result,
      campaigns,
      selectedCampaign,
      fmt: fmtUsd,
      flash,
    });
  } catch (err) {
    renderQboError(res, err);
  }
});

app.post('/analytics/scan', async (req, res) => {
  try {
    const { added, scanned } = await responses.scanInbox(settingsStore.load());
    res.redirect(
      '/analytics?scan=ok&msg=' +
        encodeURIComponent(`Inbox checked — ${scanned} messages scanned, ${added} new response${added === 1 ? '' : 's'} found.`)
    );
  } catch (err) {
    res.redirect(errorRedirect('/analytics', 'Inbox scan failed: ' + err.message));
  }
});

app.post('/responses/manual', (req, res) => {
  if (req.body.customerId) responses.toggleManual(req.body.customerId, req.body.email);
  res.redirect('/analytics');
});

// ---------- exclusion lists ----------

app.post('/exclusions/patterns/add', (req, res) => {
  exclusions.addPattern(req.body.pattern);
  res.redirect('/settings#exclusions');
});

app.post('/exclusions/patterns/remove', (req, res) => {
  exclusions.removePattern(req.body.pattern);
  res.redirect('/settings#exclusions');
});

app.post('/exclusions/customers/toggle', (req, res) => {
  if (req.body.id) exclusions.toggleCustomer(req.body.id, req.body.name || '');
  res.redirect(req.body.back || '/');
});

app.post('/exclusions/customers/remove', (req, res) => {
  exclusions.removeCustomer(req.body.id);
  res.redirect('/settings#exclusions');
});

app.listen(PORT, () => {
  console.log(`Project Outreach dashboard running at http://localhost:${PORT}`);
  scheduler.start();
});
