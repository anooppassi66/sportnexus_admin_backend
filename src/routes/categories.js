const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');
const makeUploader = require('../middleware/upload');
const { fileUrl } = makeUploader;

const upload = makeUploader('categories');

// Get all categories (tree-friendly flat list with parent info)
router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT c.*, p.name as parent_name
      FROM categories c
      LEFT JOIN categories p ON c.parent_id = p.id AND p.tenant_id = c.tenant_id
      WHERE c.tenant_id = ?
      ORDER BY c.level ASC, c.name ASC
    `, [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM categories WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    if (!rows[0]) return res.status(404).json({ error: 'Category not found' });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, upload.single('image'), async (req, res) => {
  try {
    const { name, parent_id, slug } = req.body;
    if (!name || !slug) return res.status(400).json({ error: 'Name and slug required' });

    let level = 0;
    if (parent_id) {
      const [pRows] = await db.query('SELECT level FROM categories WHERE id = ? AND tenant_id = ?', [parent_id, req.tenantId]);
      if (pRows[0]) level = pRows[0].level + 1;
    }

    const image = req.file ? fileUrl(req.file) : null;
    const [result] = await db.query(
      'INSERT INTO categories (tenant_id, name, parent_id, level, slug, image) VALUES (?, ?, ?, ?, ?, ?)',
      [req.tenantId, name, parent_id || null, level, slug, image]
    );
    res.status(201).json({ id: result.insertId, message: 'Category created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, upload.single('image'), async (req, res) => {
  try {
    const { name, parent_id, slug } = req.body;
    let level = 0;
    if (parent_id) {
      const [pRows] = await db.query('SELECT level FROM categories WHERE id = ? AND tenant_id = ?', [parent_id, req.tenantId]);
      if (pRows[0]) level = pRows[0].level + 1;
    }

    if (req.file) {
      const image = fileUrl(req.file);
      await db.query(
        'UPDATE categories SET name=?, parent_id=?, level=?, slug=?, image=? WHERE id=? AND tenant_id=?',
        [name, parent_id || null, level, slug, image, req.params.id, req.tenantId]
      );
    } else {
      await db.query(
        'UPDATE categories SET name=?, parent_id=?, level=?, slug=? WHERE id=? AND tenant_id=?',
        [name, parent_id || null, level, slug, req.params.id, req.tenantId]
      );
    }
    res.json({ message: 'Category updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE categories SET is_active = NOT is_active WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id/ancestors', auth, async (req, res) => {
  try {
    const ancestors = [];
    let currentId = parseInt(req.params.id);
    while (currentId) {
      const [rows] = await db.query('SELECT id, name, parent_id FROM categories WHERE id = ? AND tenant_id = ?', [currentId, req.tenantId]);
      if (!rows[0]) break;
      ancestors.unshift(rows[0]);
      currentId = rows[0].parent_id;
    }
    res.json(ancestors);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
