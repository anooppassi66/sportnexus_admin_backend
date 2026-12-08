const Stripe = require('stripe');
const db = require('./db');
const { decrypt } = require('./secrets');

// Each tenant takes payments into its own Stripe account, using the keys its admin saved
// under Settings. Returns null when the tenant has not set up Stripe.
async function getTenantStripe(tenantId) {
  const [rows] = await db.query(
    'SELECT stripe_secret_key, stripe_currency FROM settings WHERE tenant_id = ? LIMIT 1',
    [tenantId]
  );
  if (!rows[0]?.stripe_secret_key) return null;
  return { stripe: Stripe(decrypt(rows[0].stripe_secret_key)), currency: rows[0].stripe_currency };
}

// Stripe takes amounts in the currency's smallest unit; for zero-decimal currencies
// (e.g. JPY) that is the whole amount, not cents.
const ZERO_DECIMAL = ['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf'];

function toStripeAmount(amountCents, currency) {
  return ZERO_DECIMAL.includes(String(currency).toLowerCase()) ? Math.round(amountCents / 100) : amountCents;
}

module.exports = { getTenantStripe, toStripeAmount };
