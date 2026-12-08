const router = require('express').Router();
const db = require('../../config/db');
const PAGES = require('../../config/pages');

// GET /:key — a storefront page; an empty page with the default title if not written yet
router.get('/:key', async (req, res) => {
  try {
    if (!PAGES[req.params.key]) return res.status(404).json({ error: 'Page not found' });
    const [rows] = await db.query(
      'SELECT title, subtitle, content, updated_at FROM tenant_pages WHERE tenant_id = ? AND page_key = ?',
      [req.tenantId, req.params.key]
    );
    res.json(rows[0] || { title: PAGES[req.params.key], subtitle: '', content: '', updated_at: null });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
