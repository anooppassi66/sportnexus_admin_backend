const router = require('express').Router();
const db = require('../../config/db');

// GET / — public Stripe config for this store's checkout. Only the publishable key is
// exposed, and only when a secret key is saved too (otherwise checkout couldn't charge).
router.get('/', async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT stripe_publishable_key, stripe_secret_key IS NOT NULL AS has_secret, stripe_currency FROM settings WHERE tenant_id = ? LIMIT 1',
      [req.tenantId]
    );
    const s = rows[0];
    res.json({
      stripe_publishable_key: s?.has_secret ? s.stripe_publishable_key : null,
      currency: s?.stripe_currency || 'gbp',
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
