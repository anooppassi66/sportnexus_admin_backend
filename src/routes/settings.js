const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');
const { encrypt, decrypt } = require('../config/secrets');
const makeUploader = require('../middleware/upload');
const { fileUrl } = makeUploader;

const upload = makeUploader('branding');
const HEX_RE = /^#[0-9a-f]{6}$/i;
// Storefront colours a tenant can set: two backgrounds, the text colour used on each, and
// the link & highlight colour for coloured text on white backgrounds.
const BRAND_COLOURS = ['primary_color', 'secondary_color', 'primary_text_color', 'secondary_text_color', 'accent_color'];

// id of this tenant's settings row, creating the row if it does not exist yet
async function settingsRowId(tenantId) {
  const [rows] = await db.query('SELECT id FROM settings WHERE tenant_id = ? LIMIT 1', [tenantId]);
  if (rows[0]) return rows[0].id;
  const [result] = await db.query('INSERT INTO settings (tenant_id) VALUES (?)', [tenantId]);
  return result.insertId;
}

router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT id, margin FROM settings WHERE tenant_id = ? LIMIT 1', [req.tenantId]);
    res.json(rows[0] || { margin: 0 });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/', auth, async (req, res) => {
  try {
    const { margin } = req.body;
    const [existing] = await db.query('SELECT id FROM settings WHERE tenant_id = ? LIMIT 1', [req.tenantId]);
    if (existing[0]) {
      await db.query('UPDATE settings SET margin=? WHERE id=? AND tenant_id=?', [margin, existing[0].id, req.tenantId]);
    } else {
      await db.query('INSERT INTO settings (tenant_id, margin) VALUES (?, ?)', [req.tenantId, margin]);
    }
    res.json({ message: 'Settings updated', margin });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Payment gateway (Stripe) ──
// The secret key is stored encrypted and never sent back; the admin only sees a hint
// (prefix and last 4 characters) so they can tell which key is saved.

router.get('/payment', auth, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT stripe_publishable_key, stripe_secret_key, stripe_currency FROM settings WHERE tenant_id = ? LIMIT 1',
      [req.tenantId]
    );
    const s = rows[0] || {};
    const secret = s.stripe_secret_key ? decrypt(s.stripe_secret_key) : null;
    res.json({
      stripe_publishable_key: s.stripe_publishable_key || '',
      stripe_currency: s.stripe_currency || 'gbp',
      stripe_secret_key_hint: secret ? `${secret.slice(0, 8)}…${secret.slice(-4)}` : null,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/payment', auth, async (req, res) => {
  try {
    const publishable = String(req.body.stripe_publishable_key || '').trim();
    const newSecret = String(req.body.stripe_secret_key || '').trim(); // blank keeps the saved key
    const currency = String(req.body.stripe_currency || 'gbp').trim().toLowerCase();

    if (publishable && !publishable.startsWith('pk_')) return res.status(400).json({ error: 'Publishable key should start with pk_' });
    if (newSecret && !/^(sk|rk)_/.test(newSecret)) return res.status(400).json({ error: 'Secret key should start with sk_ (or rk_ for a restricted key)' });
    if (!/^[a-z]{3}$/.test(currency)) return res.status(400).json({ error: 'Currency must be a 3-letter code such as gbp' });

    const [existing] = await db.query('SELECT id, stripe_secret_key FROM settings WHERE tenant_id = ? LIMIT 1', [req.tenantId]);
    const secret = newSecret || (existing[0]?.stripe_secret_key ? decrypt(existing[0].stripe_secret_key) : '');

    // With only one key, checkout would show a card form but never charge it.
    if (!publishable || !secret) return res.status(400).json({ error: 'Both the publishable key and the secret key are required' });
    if (publishable.includes('_test_') !== secret.includes('_test_')) {
      return res.status(400).json({ error: 'Keys must both be test keys or both be live keys' });
    }

    if (existing[0]) {
      await db.query(
        'UPDATE settings SET stripe_publishable_key=?, stripe_secret_key=?, stripe_currency=? WHERE id=? AND tenant_id=?',
        [publishable, encrypt(secret), currency, existing[0].id, req.tenantId]
      );
    } else {
      await db.query(
        'INSERT INTO settings (tenant_id, stripe_publishable_key, stripe_secret_key, stripe_currency) VALUES (?, ?, ?, ?)',
        [req.tenantId, publishable, encrypt(secret), currency]
      );
    }
    res.json({ message: 'Payment settings updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/payment', auth, async (req, res) => {
  try {
    await db.query(
      'UPDATE settings SET stripe_publishable_key=NULL, stripe_secret_key=NULL WHERE tenant_id=?',
      [req.tenantId]
    );
    res.json({ message: 'Payment settings removed' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Shipping (Easyship) ──
// Both values are stored encrypted and never sent back.

router.get('/easyship', auth, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT easyship_api_key, easyship_webhook_secret FROM settings WHERE tenant_id = ? LIMIT 1',
      [req.tenantId]
    );
    const apiKey = rows[0]?.easyship_api_key ? decrypt(rows[0].easyship_api_key) : null;
    res.json({
      api_key_hint: apiKey ? `${apiKey.slice(0, 5)}…${apiKey.slice(-4)}` : null,
      webhook_secret_set: !!rows[0]?.easyship_webhook_secret,
      // The tenant registers this URL in their Easyship dashboard.
      webhook_path: `/api/shipments/webhook/easyship/${req.tenant.slug}`,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/easyship', auth, async (req, res) => {
  try {
    const apiKey = String(req.body.api_key || '').trim();             // blank keeps the saved key
    const webhookSecret = String(req.body.webhook_secret || '').trim(); // blank keeps the saved secret
    const [rows] = await db.query('SELECT easyship_api_key FROM settings WHERE tenant_id = ? LIMIT 1', [req.tenantId]);
    if (!apiKey && !rows[0]?.easyship_api_key) return res.status(400).json({ error: 'Easyship API key is required' });

    const id = await settingsRowId(req.tenantId);
    await db.query(
      `UPDATE settings SET easyship_api_key = COALESCE(?, easyship_api_key),
         easyship_webhook_secret = COALESCE(?, easyship_webhook_secret) WHERE id = ? AND tenant_id = ?`,
      [apiKey ? encrypt(apiKey) : null, webhookSecret ? encrypt(webhookSecret) : null, id, req.tenantId]
    );
    res.json({ message: 'Shipping settings updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/easyship', auth, async (req, res) => {
  try {
    await db.query('UPDATE settings SET easyship_api_key=NULL, easyship_webhook_secret=NULL WHERE tenant_id=?', [req.tenantId]);
    res.json({ message: 'Shipping settings removed' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Branding (storefront logo and colours) ──

router.get('/branding', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`SELECT logo, ${BRAND_COLOURS.join(', ')} FROM settings WHERE tenant_id = ? LIMIT 1`, [req.tenantId]);
    res.json(rows[0] || Object.fromEntries(['logo', ...BRAND_COLOURS].map(k => [k, null])));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Multipart: optional `logo` file, the BRAND_COLOURS (blank = default), and remove_logo=1
// to clear the logo.
router.put('/branding', auth, upload.single('logo'), async (req, res) => {
  try {
    const colours = BRAND_COLOURS.map(k => String(req.body[k] || '').trim() || null);
    if (colours.some(c => c && !HEX_RE.test(c))) {
      return res.status(400).json({ error: 'Colours must be hex codes such as #f69a39' });
    }

    const id = await settingsRowId(req.tenantId);
    let query = `UPDATE settings SET ${BRAND_COLOURS.map(k => `${k}=?`).join(', ')}`;
    const params = [...colours];
    if (req.file) { query += ', logo=?'; params.push(fileUrl(req.file)); }
    else if (req.body.remove_logo === '1') query += ', logo=NULL';
    query += ' WHERE id=? AND tenant_id=?';
    params.push(id, req.tenantId);
    await db.query(query, params);
    res.json({ message: 'Branding updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
