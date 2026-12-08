const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

function slugify(str) {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM blog_categories WHERE tenant_id = ? ORDER BY name ASC', [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, async (req, res) => {
  try {
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: 'Name required' });
    const slug = slugify(name);
    const [result] = await db.query(
      'INSERT INTO blog_categories (tenant_id, name, slug) VALUES (?, ?, ?)',
      [req.tenantId, name, slug]
    );
    res.status(201).json({ id: result.insertId, message: 'Category created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, async (req, res) => {
  try {
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: 'Name required' });
    const slug = slugify(name);
    await db.query('UPDATE blog_categories SET name=?, slug=? WHERE id=? AND tenant_id=?', [name, slug, req.params.id, req.tenantId]);
    res.json({ message: 'Updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE blog_categories SET is_active = NOT is_active WHERE id=? AND tenant_id=?', [req.params.id, req.tenantId]);
    res.json({ message: 'Toggled' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
