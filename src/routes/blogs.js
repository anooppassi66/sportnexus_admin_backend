const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');
const makeUploader = require('../middleware/upload');
const { fileUrl } = makeUploader;

const upload = makeUploader('blogs');

async function generateSlug(tenantId, title, excludeId = null) {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  let slug = base, i = 2;
  while (true) {
    const q = excludeId
      ? 'SELECT id FROM blogs WHERE tenant_id=? AND slug=? AND id!=?'
      : 'SELECT id FROM blogs WHERE tenant_id=? AND slug=?';
    const [rows] = await db.query(q, excludeId ? [tenantId, slug, excludeId] : [tenantId, slug]);
    if (!rows[0]) return slug;
    slug = `${base}-${i++}`;
  }
}

router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT b.*, bc.name as category_name
      FROM blogs b
      LEFT JOIN blog_categories bc ON b.category_id = bc.id AND bc.tenant_id = b.tenant_id
      WHERE b.tenant_id = ?
      ORDER BY b.created_at DESC
    `, [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, upload.single('image'), async (req, res) => {
  try {
    const { category_id, title, description } = req.body;
    if (!title) return res.status(400).json({ error: 'Title required' });
    const slug = await generateSlug(req.tenantId, title);
    const image = req.file ? fileUrl(req.file) : null;
    const [result] = await db.query(
      'INSERT INTO blogs (tenant_id, category_id, title, slug, description, image) VALUES (?,?,?,?,?,?)',
      [req.tenantId, category_id || null, title, slug, description || '', image]
    );
    res.status(201).json({ id: result.insertId, slug, message: 'Blog created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, upload.single('image'), async (req, res) => {
  try {
    const { category_id, title, description } = req.body;
    if (!title) return res.status(400).json({ error: 'Title required' });
    const slug = await generateSlug(req.tenantId, title, req.params.id);
    let query = 'UPDATE blogs SET category_id=?, title=?, slug=?, description=?';
    const params = [category_id || null, title, slug, description || ''];
    if (req.file) { query += ', image=?'; params.push(fileUrl(req.file)); }
    query += ' WHERE id=? AND tenant_id=?';
    params.push(req.params.id, req.tenantId);
    await db.query(query, params);
    res.json({ slug, message: 'Blog updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE blogs SET is_active = NOT is_active WHERE id=? AND tenant_id=?', [req.params.id, req.tenantId]);
    res.json({ message: 'Toggled' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
