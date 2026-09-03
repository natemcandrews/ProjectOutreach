// Fallback when no threshold is configured in outreach settings.
const DEFAULT_OVERDUE_DAYS = 90;

// 'overdue' is a function of the configurable threshold, so it is derived here
// rather than baked into fetched data — see applyStatus.
function statusFor(daysSinceOrder, overdueDays) {
  if (daysSinceOrder === null) return 'never';
  return daysSinceOrder > overdueDays ? 'overdue' : 'active';
}

// Re-stamp status on an already-fetched { customers, invoices } payload. Lets a
// cached fetch be reinterpreted against a changed threshold without refetching.
function applyStatus(data, overdueDays) {
  const days = Number(overdueDays) > 0 ? Number(overdueDays) : DEFAULT_OVERDUE_DAYS;
  return {
    ...data,
    customers: data.customers.map((c) => ({ ...c, status: statusFor(c.daysSinceOrder, days) })),
  };
}

function apiBase() {
  return process.env.QBO_ENVIRONMENT === 'production'
    ? 'https://quickbooks.api.intuit.com'
    : 'https://sandbox-quickbooks.api.intuit.com';
}

async function query(client, realmId, sql) {
  const url =
    `${apiBase()}/v3/company/${realmId}/query?query=${encodeURIComponent(sql)}&minorversion=73`;
  const response = await client.makeApiCall({ url });
  return response.json;
}

// Fetch all rows for an entity, paginating in blocks of 1000.
async function queryAll(client, realmId, selectSql, entityName) {
  const rows = [];
  const pageSize = 1000;
  let start = 1;
  for (;;) {
    const sql = `${selectSql} STARTPOSITION ${start} MAXRESULTS ${pageSize}`;
    const data = await query(client, realmId, sql);
    const batch = (data.QueryResponse && data.QueryResponse[entityName]) || [];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    start += pageSize;
  }
  return rows;
}

async function getAllCustomers(client, realmId) {
  return queryAll(client, realmId, 'SELECT * FROM Customer WHERE Active = true', 'Customer');
}

// All invoices, slimmed: [{ id, customerId, txnDate, amount }]
async function getInvoiceSummaries(client, realmId) {
  const invoices = await queryAll(
    client,
    realmId,
    'SELECT Id, CustomerRef, TxnDate, TotalAmt FROM Invoice',
    'Invoice'
  );
  return invoices
    .filter((inv) => inv.CustomerRef && inv.CustomerRef.value && inv.TxnDate)
    .map((inv) => ({
      id: inv.Id,
      customerId: inv.CustomerRef.value,
      txnDate: inv.TxnDate,
      amount: Number(inv.TotalAmt) || 0,
    }));
}

// Combined data: customer rows with last order info/status, plus raw invoice summaries.
async function getCustomerFollowUpData(client, realmId, overdueDays = DEFAULT_OVERDUE_DAYS) {
  const [rawCustomers, invoices] = await Promise.all([
    getAllCustomers(client, realmId),
    getInvoiceSummaries(client, realmId),
  ]);

  const lastInvoiceDates = {};
  for (const inv of invoices) {
    if (!lastInvoiceDates[inv.customerId] || inv.txnDate > lastInvoiceDates[inv.customerId]) {
      lastInvoiceDates[inv.customerId] = inv.txnDate;
    }
  }

  const today = new Date();
  const customers = rawCustomers.map((c) => {
    const lastOrderDate = lastInvoiceDates[c.Id] || null;
    let daysSinceOrder = null;
    if (lastOrderDate) {
      daysSinceOrder = Math.floor((today - new Date(lastOrderDate)) / 86400000);
    }
    const status = statusFor(daysSinceOrder, Number(overdueDays) || DEFAULT_OVERDUE_DAYS);
    return {
      id: c.Id,
      displayName: c.DisplayName || c.FullyQualifiedName || '(unnamed)',
      email: (c.PrimaryEmailAddr && c.PrimaryEmailAddr.Address) || '',
      phone: (c.PrimaryPhone && c.PrimaryPhone.FreeFormNumber) || '',
      lastOrderDate,
      daysSinceOrder,
      status,
    };
  });

  return { customers, invoices };
}

module.exports = { getCustomerFollowUpData, applyStatus, statusFor, DEFAULT_OVERDUE_DAYS };
