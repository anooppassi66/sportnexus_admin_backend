const router = require('express').Router();
const db = require('../../config/db');

// GET / — the store the current host belongs to (resolved by the tenant middleware),
// with the branding its admin set under Settings
router.get('/', async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT logo, primary_color, secondary_color, primary_text_color, secondary_text_color, accent_color FROM settings WHERE tenant_id = ? LIMIT 1',
      [req.tenantId]
    );
    res.json({
      name: req.tenant.name,
      slug: req.tenant.slug,
      contact_email: req.tenant.contact_email,
      logo: rows[0]?.logo || null,
      primary_color: rows[0]?.primary_color || null,
      secondary_color: rows[0]?.secondary_color || null,
      primary_text_color: rows[0]?.primary_text_color || null,
      secondary_text_color: rows[0]?.secondary_text_color || null,
      accent_color: rows[0]?.accent_color || null,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
