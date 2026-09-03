const { ImapFlow } = require('imapflow');
const log = require('./log');

const SCAN_THROTTLE_MS = 15 * 60 * 1000;
let lastScanAt = 0;

// Classify a reply by the subjects the CTA mailto buttons generate (mailer.js ctaLinks).
function classifySubject(subject) {
  const s = (subject || '').toLowerCase();
  if (s.includes('reorder request')) return 'reorder';
  if (s.includes('new order inquiry')) return 'new-order';
  return 'reply';
}

// Scan the outreach inbox for replies from contacted customers.
// Returns { added, scanned } or throws with a readable message.
async function scanInbox(settings) {
  const { sends, responses } = log.loadLog();
  if (!sends.length) return { added: 0, scanned: 0 };
  if (!settings.imap.host) throw new Error('IMAP host is not set — add it on the Settings page.');

  // Contacted customers, by lowercase email
  const customerByEmail = {};
  for (const s of sends) customerByEmail[s.email.toLowerCase()] = s.customerId;
  const knownMessageIds = new Set(responses.map((r) => r.messageId).filter(Boolean));
  const firstSendDate = new Date(sends.reduce((min, s) => (s.sentAt < min ? s.sentAt : min), sends[0].sentAt));

  const client = new ImapFlow({
    host: settings.imap.host,
    port: Number(settings.imap.port) || 993,
    secure: true,
    auth: { user: settings.smtp.user, pass: settings.smtp.pass },
    logger: false,
  });

  const found = [];
  let scanned = 0;
  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      for await (const msg of client.fetch({ since: firstSendDate }, { envelope: true })) {
        scanned++;
        const env = msg.envelope;
        const fromAddr = env.from && env.from[0] && env.from[0].address;
        if (!fromAddr) continue;
        const customerId = customerByEmail[fromAddr.toLowerCase()];
        if (!customerId) continue;
        if (env.messageId && knownMessageIds.has(env.messageId)) continue;
        found.push({
          customerId,
          email: fromAddr,
          respondedAt: (env.date ? new Date(env.date) : new Date()).toISOString(),
          kind: classifySubject(env.subject),
          source: 'imap',
          messageId: env.messageId || null,
        });
        if (env.messageId) knownMessageIds.add(env.messageId);
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }

  if (found.length) log.appendResponses(found);
  lastScanAt = Date.now();
  return { added: found.length, scanned };
}

// Auto-scan at most once per throttle window; never throws.
async function scanIfDue(settings) {
  if (Date.now() - lastScanAt < SCAN_THROTTLE_MS) return null;
  if (!settings.imap.host || !settings.smtp.user || !settings.smtp.pass) return null;
  try {
    return await scanInbox(settings);
  } catch (err) {
    console.error('[responses] Inbox scan failed:', err.message);
    lastScanAt = Date.now(); // don't retry a failing mailbox on every page load
    return null;
  }
}

// Toggle a manual response mark for a customer.
function toggleManual(customerId, email) {
  const data = log.loadLog();
  const idx = data.responses.findIndex((r) => r.customerId === customerId && r.source === 'manual');
  if (idx >= 0) {
    data.responses.splice(idx, 1);
  } else {
    data.responses.push({
      customerId,
      email: email || '',
      respondedAt: new Date().toISOString(),
      kind: 'reply',
      source: 'manual',
      messageId: null,
    });
  }
  log.saveLog(data);
}

module.exports = { scanInbox, scanIfDue, toggleManual, classifySubject };
