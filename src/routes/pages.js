const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');
const PAGES = require('../config/pages');

// GET / — all editable pages for this tenant, with defaults for pages not written yet
router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT page_key, title, subtitle, content, updated_at FROM tenant_pages WHERE tenant_id = ?',
      [req.tenantId]
    );
    res.json(Object.entries(PAGES).map(([page_key, label]) => {
      const row = rows.find(r => r.page_key === page_key);
      return {
        page_key, label,
        title: row?.title || label,
        subtitle: row?.subtitle || '',
        content: row?.content || '',
        updated_at: row?.updated_at || null,
      };
    }));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PUT /:key — save a page. Content is plain text: a line starting with "## " begins a section.
router.put('/:key', auth, async (req, res) => {
  try {
    if (!PAGES[req.params.key]) return res.status(404).json({ error: 'Unknown page' });
    const { title, subtitle, content } = req.body;
    if (!title?.trim()) return res.status(400).json({ error: 'Title is required' });
    await db.query(
      `INSERT INTO tenant_pages (tenant_id, page_key, title, subtitle, content) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE title = VALUES(title), subtitle = VALUES(subtitle), content = VALUES(content)`,
      [req.tenantId, req.params.key, title.trim(), subtitle || '', content || '']
    );
    res.json({ message: 'Page saved' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
