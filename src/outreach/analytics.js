const FOLLOW_UP_ID = 'follow-up';

// A 'reorder' response means the customer is repeating their usual order, so its
// value is the amount of their most recent invoice — pulled automatically, even
// before the new invoice lands in QBO. Other response kinds carry no amount.
//
// campaignId scopes the funnel to a single campaign's sends; pass 'all' to
// include every campaign. Sends logged before campaigns existed carry no
// campaignId and belong to the follow-up campaign. Responses arrive by inbox
// scan with no campaign of their own, so each is attributed to whichever
// campaign contacted that customer.
function computeAnalytics(customers, invoices, log, campaignId = FOLLOW_UP_ID) {
  const responses = log.responses;
  const sends =
    !campaignId || campaignId === 'all'
      ? log.sends
      : log.sends.filter((s) => (s.campaignId || FOLLOW_UP_ID) === campaignId);
  const customerById = {};
  for (const c of customers) customerById[c.id] = c;

  const lastInvoiceByCustomer = {};
  for (const inv of invoices) {
    const prev = lastInvoiceByCustomer[inv.customerId];
    if (!prev || inv.txnDate > prev.txnDate) lastInvoiceByCustomer[inv.customerId] = inv;
  }

  // Group per contacted customer
  const contacted = {};
  for (const s of sends) {
    if (!contacted[s.customerId]) contacted[s.customerId] = { sends: [], responses: [] };
    contacted[s.customerId].sends.push(s);
  }
  for (const r of responses) {
    if (contacted[r.customerId]) contacted[r.customerId].responses.push(r);
  }

  // Per-customer rows
  const rows = Object.entries(contacted).map(([customerId, entry]) => {
    const customer = customerById[customerId];
    const lastSend = entry.sends.reduce((m, s) => (s.sentAt > m ? s.sentAt : m), entry.sends[0].sentAt);
    const bestResponse =
      entry.responses.find((r) => r.kind === 'reorder') ||
      entry.responses.find((r) => r.kind === 'new-order') ||
      entry.responses[0] ||
      null;
    const hasReorder = entry.responses.some((r) => r.kind === 'reorder');
    const lastInvoice = lastInvoiceByCustomer[customerId] || null;
    return {
      customerId,
      name: customer ? customer.displayName : entry.sends[0].name || 'Unknown',
      email: entry.sends[0].email,
      emailsSent: entry.sends.length,
      lastSentAt: lastSend,
      response: bestResponse,
      hasManualResponse: entry.responses.some((r) => r.source === 'manual'),
      reorderValue: hasReorder && lastInvoice ? lastInvoice.amount : 0,
      reorderInvoice: hasReorder ? lastInvoice : null,
    };
  });
  rows.sort((a, b) => b.reorderValue - a.reorderValue || b.lastSentAt.localeCompare(a.lastSentAt));

  // Monthly reorder revenue (by the month of the customer's first reorder response)
  const byMonth = {};
  for (const row of rows) {
    if (!row.reorderValue) continue;
    const firstReorder = contacted[row.customerId].responses
      .filter((r) => r.kind === 'reorder')
      .sort((a, b) => a.respondedAt.localeCompare(b.respondedAt))[0];
    const month = firstReorder.respondedAt.slice(0, 7); // YYYY-MM
    byMonth[month] = (byMonth[month] || 0) + row.reorderValue;
  }
  const monthly = Object.entries(byMonth)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, revenue]) => ({ month, revenue }));

  const respondedCustomers = rows.filter((r) => r.response).length;
  return {
    totals: {
      emailsSent: sends.length,
      customersContacted: rows.length,
      responses: respondedCustomers,
      responseRate: rows.length ? Math.round((respondedCustomers / rows.length) * 100) : 0,
      reorderRevenue: rows.reduce((sum, r) => sum + r.reorderValue, 0),
      reorderCustomers: rows.filter((r) => r.reorderInvoice !== null).length,
    },
    rows,
    monthly,
  };
}

module.exports = { computeAnalytics };
