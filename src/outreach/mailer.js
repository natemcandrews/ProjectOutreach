const nodemailer = require('nodemailer');
const settingsStore = require('./settings');
const { appendSends, getLastContacted } = require('./log');

const SEND_DELAY_MS = 500; // small gap between messages to stay polite with SMTP hosts

// ---------- template rendering ----------

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fillPlaceholders(text, customer) {
  return text
    .replace(/\{\{\s*name\s*\}\}/g, customer.displayName)
    .replace(/\{\{\s*lastOrderDate\s*\}\}/g, customer.lastOrderDate || 'a while back')
    .replace(/\{\{\s*daysSince\s*\}\}/g, customer.daysSinceOrder != null ? String(customer.daysSinceOrder) : 'many');
}

function mailtoLink(outreachEmail, subject, body) {
  return `mailto:${outreachEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function ctaLinks(outreachEmail, customer) {
  return {
    reorder: mailtoLink(
      outreachEmail,
      `Reorder request — ${customer.displayName}`,
      `Hi,\n\nWe'd like to place a reorder of our usual items. Please send over an order confirmation or let us know if you need anything from us.\n\nThanks,\n${customer.displayName}`
    ),
    newOrder: mailtoLink(
      outreachEmail,
      `New order inquiry — ${customer.displayName}`,
      `Hi,\n\nWe're interested in placing a new order and would like to speak with a sales rep about options and pricing.\n\nThanks,\n${customer.displayName}`
    ),
  };
}

// Inline-styled buttons — email clients ignore stylesheets
const BTN_STYLE =
  'display:inline-block;padding:10px 22px;margin:0 6px;border-radius:6px;' +
  'font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;font-weight:600;' +
  'text-decoration:none;';

// opts.includeCtas — append the two mailto call-to-action buttons. On for the
// follow-up campaign (responses.js classifies replies by their subject lines);
// promos usually put their own links in the body instead.
function renderEmail(template, customer, outreachEmail, opts = {}) {
  const includeCtas = opts.includeCtas !== false;
  const subject = fillPlaceholders(template.subject, customer);
  const bodyText = fillPlaceholders(template.body, customer);
  const links = includeCtas ? ctaLinks(outreachEmail, customer) : null;

  const html = [
    '<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.6;color:#222;max-width:560px;margin:0 auto;">',
    ...bodyText.split('\n').map((line) => (line.trim() ? `<p style="margin:0 0 4px;">${escapeHtml(line)}</p>` : '<br>')),
    ...(includeCtas
      ? [
          '<div style="text-align:center;margin:28px 0;">',
          `<a href="${links.reorder}" style="${BTN_STYLE}background:#2a78d6;color:#ffffff;">Reorder now</a>`,
          `<a href="${links.newOrder}" style="${BTN_STYLE}background:#ffffff;color:#2a78d6;border:2px solid #2a78d6;">Request a new order</a>`,
          '</div>',
        ]
      : []),
    `<p style="color:#898781;font-size:12px;">Or simply reply to this email — it comes straight to us at ${escapeHtml(outreachEmail)}.</p>`,
    '</div>',
  ].join('\n');

  const text = [
    bodyText,
    '',
    ...(includeCtas ? [`Reorder now: ${links.reorder}`, `Request a new order: ${links.newOrder}`, ''] : []),
    'Or simply reply to this email.',
  ].join('\n');

  return { subject, html, text };
}

// ---------- sending ----------

function createTransport(smtp) {
  return nodemailer.createTransport({
    host: smtp.host,
    port: Number(smtp.port) || 587,
    secure: Boolean(smtp.secure),
    auth: { user: smtp.user, pass: smtp.pass },
  });
}

async function sendTestEmail(settings, campaign) {
  const transporter = createTransport(settings.smtp);
  await transporter.verify();
  const sample = {
    id: 'test',
    displayName: 'Test Customer',
    email: settings.outreachEmail,
    lastOrderDate: '2026-01-15',
    daysSinceOrder: 187,
  };
  const { subject, html, text } = renderEmail(campaign.template, sample, settings.outreachEmail, {
    includeCtas: campaign.includeCtas,
  });
  await transporter.sendMail({
    from: settings.outreachEmail,
    to: settings.outreachEmail,
    replyTo: settings.outreachEmail,
    subject: `[TEST] ${subject}`,
    html,
    text,
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sends one email per customer using the campaign's template; returns
// per-recipient results and logs the successes against the campaign.
async function sendBatch(customers, campaign) {
  const settings = settingsStore.load();
  if (!settingsStore.isConfigured(settings)) {
    throw new Error('Outreach email is not configured — visit /settings first.');
  }
  const transporter = createTransport(settings.smtp);
  const results = [];
  const logEntries = [];

  for (const customer of customers) {
    const { subject, html, text } = renderEmail(campaign.template, customer, settings.outreachEmail, {
      includeCtas: campaign.includeCtas,
    });
    try {
      await transporter.sendMail({
        from: settings.outreachEmail,
        to: customer.email,
        replyTo: settings.outreachEmail,
        subject,
        html,
        text,
      });
      results.push({ customer, ok: true });
      logEntries.push({
        customerId: customer.id,
        name: customer.displayName,
        email: customer.email,
        sentAt: new Date().toISOString(),
        campaignId: campaign.id,
        campaignType: campaign.kind,
      });
    } catch (err) {
      results.push({ customer, ok: false, error: err.message });
    }
    if (customers.length > 1) await sleep(SEND_DELAY_MS);
  }

  if (logEntries.length) appendSends(logEntries);
  return results;
}

module.exports = { renderEmail, sendBatch, sendTestEmail, getLastContacted };
