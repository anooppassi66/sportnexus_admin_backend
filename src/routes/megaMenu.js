const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

// Each row is one item in the storefront's category bar: `title` is the label, `link` where it
// goes, `highlight` shows it in the store's highlight colour, `data` the optional dropdown.
// Links are site paths ("/cricket/bats") or http(s) URLs, never javascript: and the like.
function menuLink(link) {
  const l = (link || '').trim();
  if (!l) return null;
  return /^\/(?!\/)|^https?:\/\//i.test(l) ? l : undefined;
}

router.get('/', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM mega_menu WHERE tenant_id = ? ORDER BY sort_order ASC, id ASC', [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM mega_menu WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    if (!rows[0]) return res.status(404).json({ error: 'Menu not found' });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, async (req, res) => {
  try {
    const { title, slug, data, sort_order, highlight } = req.body;
    if (!title || !slug) return res.status(400).json({ error: 'Title and slug required' });
    const link = menuLink(req.body.link);
    if (link === undefined) return res.status(400).json({ error: 'Link must start with / or http(s)://' });
    const [result] = await db.query(
      'INSERT INTO mega_menu (tenant_id, title, slug, link, highlight, data, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [req.tenantId, title, slug, link, highlight ? 1 : 0, JSON.stringify(data || {}), sort_order || 0]
    );
    res.status(201).json({ id: result.insertId, message: 'Menu item created' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'A menu item with this name already exists' });
    res.status(500).json({ error: err.message });
  }
});

router.put('/:id', auth, async (req, res) => {
  try {
    const { title, slug, data, sort_order, highlight } = req.body;
    const link = menuLink(req.body.link);
    if (link === undefined) return res.status(400).json({ error: 'Link must start with / or http(s)://' });
    await db.query(
      'UPDATE mega_menu SET title=?, slug=?, link=?, highlight=?, data=?, sort_order=? WHERE id=? AND tenant_id=?',
      [title, slug, link, highlight ? 1 : 0, JSON.stringify(data || {}), sort_order || 0, req.params.id, req.tenantId]
    );
    res.json({ message: 'Menu item updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE mega_menu SET is_active = NOT is_active WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/:id', auth, async (req, res) => {
  try {
    await db.query('DELETE FROM mega_menu WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Menu item deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
