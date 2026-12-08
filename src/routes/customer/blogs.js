const router = require('express').Router();
const db = require('../../config/db');

router.get('/', async (req, res) => {
  try {
    const { category } = req.query;
    let where = 'b.tenant_id = ? AND b.is_active = 1';
    const params = [req.tenantId];
    if (category) { where += ' AND bc.slug = ?'; params.push(category); }

    const [rows] = await db.query(`
      SELECT b.id, b.title, b.slug, b.image, b.description, b.created_at,
        bc.id as category_id, bc.name as category_name, bc.slug as category_slug
      FROM blogs b
      LEFT JOIN blog_categories bc ON b.category_id = bc.id AND bc.tenant_id = b.tenant_id
      WHERE ${where}
      ORDER BY b.created_at DESC
    `, params);

    const [cats] = await db.query(
      'SELECT id, name, slug FROM blog_categories WHERE tenant_id = ? AND is_active = 1 ORDER BY name ASC',
      [req.tenantId]
    );

    res.json({ blogs: rows, categories: cats });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:slug', async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT b.*, bc.name as category_name, bc.slug as category_slug
      FROM blogs b
      LEFT JOIN blog_categories bc ON b.category_id = bc.id AND bc.tenant_id = b.tenant_id
      WHERE b.tenant_id = ? AND b.slug = ? AND b.is_active = 1
    `, [req.tenantId, req.params.slug]);

    if (!rows[0]) return res.status(404).json({ error: 'Blog not found' });
    const blog = rows[0];

    const [related] = await db.query(`
      SELECT id, title, slug, image, description, created_at
      FROM blogs
      WHERE tenant_id = ? AND is_active = 1 AND id != ? AND category_id = ?
      ORDER BY created_at DESC LIMIT 3
    `, [req.tenantId, blog.id, blog.category_id || 0]);

    res.json({ ...blog, related });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
