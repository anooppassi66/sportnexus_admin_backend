const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');
const makeUploader = require('../middleware/upload');
const { fileUrl } = makeUploader;

const upload = makeUploader('products');

async function generateSlug(tenantId, name, excludeId = null) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  let slug = base;
  let i = 2;
  while (true) {
    const q = excludeId
      ? 'SELECT id FROM products WHERE tenant_id = ? AND slug = ? AND id != ?'
      : 'SELECT id FROM products WHERE tenant_id = ? AND slug = ?';
    const [rows] = await db.query(q, excludeId ? [tenantId, slug, excludeId] : [tenantId, slug]);
    if (!rows[0]) return slug;
    slug = `${base}-${i++}`;
  }
}

router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT p.*, b.brand_name
      FROM products p
      LEFT JOIN brands b ON p.brand_id = b.id AND b.tenant_id = p.tenant_id
      WHERE p.tenant_id = ?
      ORDER BY p.created_at DESC
    `, [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT p.*, b.brand_name FROM products p
      LEFT JOIN brands b ON p.brand_id = b.id AND b.tenant_id = p.tenant_id WHERE p.id = ? AND p.tenant_id = ?
    `, [req.params.id, req.tenantId]);
    if (!rows[0]) return res.status(404).json({ error: 'Product not found' });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, upload.array('images', 10), async (req, res) => {
  try {
    const { product_code, name, description, category_id, brand_id, sell_price } = req.body;
    if (!product_code || !name) return res.status(400).json({ error: 'Product code and name required' });

    // If category_id is pre-built (contains commas), use directly; otherwise walk ancestors
    let allCategoryIds = [];
    if (category_id) {
      if (String(category_id).includes(',')) {
        allCategoryIds = String(category_id).split(',').map(s => s.trim()).filter(Boolean);
      } else {
        allCategoryIds = [category_id];
        let cid = parseInt(category_id);
        while (cid) {
          const [rows] = await db.query('SELECT parent_id FROM categories WHERE id = ? AND tenant_id = ?', [cid, req.tenantId]);
          if (!rows[0] || !rows[0].parent_id) break;
          allCategoryIds.unshift(rows[0].parent_id);
          cid = rows[0].parent_id;
        }
      }
    }

    const images = req.files ? req.files.map(fileUrl).join(',') : '';
    const slug = await generateSlug(req.tenantId, name);
    const [result] = await db.query(
      'INSERT INTO products (tenant_id, product_code, name, slug, description, category_id, brand_id, images, sell_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [req.tenantId, product_code, name, slug, description, allCategoryIds.join(','), brand_id || null, images, sell_price || 0]
    );
    res.status(201).json({ id: result.insertId, message: 'Product created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, upload.array('images', 10), async (req, res) => {
  try {
    const { product_code, name, description, category_id, brand_id, sell_price } = req.body;

    let allCategoryIds = [];
    if (category_id) {
      if (String(category_id).includes(',')) {
        allCategoryIds = String(category_id).split(',').map(s => s.trim()).filter(Boolean);
      } else {
        allCategoryIds = [category_id];
        let cid = parseInt(category_id);
        while (cid) {
          const [rows] = await db.query('SELECT parent_id FROM categories WHERE id = ? AND tenant_id = ?', [cid, req.tenantId]);
          if (!rows[0] || !rows[0].parent_id) break;
          allCategoryIds.unshift(rows[0].parent_id);
          cid = rows[0].parent_id;
        }
      }
    }

    const slug = await generateSlug(req.tenantId, name, req.params.id);

    // existing_images: JSON array of paths the admin wants to keep
    let existingImages = [];
    if (req.body.existing_images !== undefined) {
      try { existingImages = JSON.parse(req.body.existing_images); } catch { existingImages = []; }
    } else {
      // not sent — keep whatever is in DB (no image management happened)
      const [cur] = await db.query('SELECT images FROM products WHERE id=? AND tenant_id=?', [req.params.id, req.tenantId]);
      existingImages = cur[0]?.images ? cur[0].images.split(',').filter(Boolean) : [];
    }
    const newImages = req.files ? req.files.map(fileUrl) : [];
    const allImages = [...existingImages, ...newImages];

    let query = 'UPDATE products SET product_code=?, name=?, slug=?, description=?, category_id=?, brand_id=?, sell_price=?, images=?';
    const params = [product_code, name, slug, description, allCategoryIds.join(','), brand_id || null, sell_price || 0, allImages.join(',')];
    query += ' WHERE id=? AND tenant_id=?';
    params.push(req.params.id, req.tenantId);
    await db.query(query, params);
    res.json({ message: 'Product updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE products SET is_active = NOT is_active WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Get variants for a product
router.get('/:id/variants', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM product_variants WHERE product_id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Get services assigned to a product
router.get('/:id/services', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT so.id, so.name, so.price, so.category_id, sc.name as category_name
      FROM product_service_links psl
      JOIN service_offerings so ON psl.offering_id = so.id AND so.tenant_id = psl.tenant_id
      LEFT JOIN service_categories sc ON so.category_id = sc.id AND sc.tenant_id = so.tenant_id
      WHERE psl.product_id = ? AND psl.tenant_id = ?
    `, [req.params.id, req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Set (replace) services for a product
router.put('/:id/services', auth, async (req, res) => {
  try {
    const { offering_ids } = req.body;
    const ids = Array.isArray(offering_ids) ? offering_ids.map(Number).filter(Boolean) : [];
    await db.query('DELETE FROM product_service_links WHERE product_id=? AND tenant_id=?', [req.params.id, req.tenantId]);
    if (ids.length) {
      const values = ids.map(oid => [req.tenantId, req.params.id, oid]);
      await db.query('INSERT INTO product_service_links (tenant_id, product_id, offering_id) VALUES ?', [values]);
    }
    res.json({ message: 'Services updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Get addons assigned to a product
router.get('/:id/addons', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT a.id, a.name, a.price
      FROM product_addon_links pal
      JOIN addons a ON pal.addon_id = a.id AND a.tenant_id = pal.tenant_id
      WHERE pal.product_id = ? AND pal.tenant_id = ?
    `, [req.params.id, req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Set (replace) addons for a product
router.put('/:id/addons', auth, async (req, res) => {
  try {
    const { addon_ids } = req.body;
    const ids = Array.isArray(addon_ids) ? addon_ids.map(Number).filter(Boolean) : [];
    await db.query('DELETE FROM product_addon_links WHERE product_id=? AND tenant_id=?', [req.params.id, req.tenantId]);
    if (ids.length) {
      const values = ids.map(aid => [req.tenantId, req.params.id, aid]);
      await db.query('INSERT INTO product_addon_links (tenant_id, product_id, addon_id) VALUES ?', [values]);
    }
    res.json({ message: 'Addons updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
