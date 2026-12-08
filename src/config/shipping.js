const db = require('./db');
const { decrypt } = require('./secrets');

// Each tenant ships through its own Easyship account, using the keys its admin saved under
// Settings. Returns null when the tenant has not set up Easyship.
async function getTenantEasyship(tenantId) {
  const [rows] = await db.query(
    'SELECT easyship_api_key, easyship_webhook_secret FROM settings WHERE tenant_id = ? LIMIT 1',
    [tenantId]
  );
  const s = rows[0];
  if (!s?.easyship_api_key && !s?.easyship_webhook_secret) return null;
  return {
    apiKey: s.easyship_api_key ? decrypt(s.easyship_api_key) : null,
    webhookSecret: s.easyship_webhook_secret ? decrypt(s.easyship_webhook_secret) : null,
  };
}

module.exports = { getTenantEasyship };
