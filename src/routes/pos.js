const express = require('express');
const router = express.Router();
const db = require('../config/db');
const storeAuth = require('../middleware/storeAuth');
const auth = require('../middleware/auth');

// ── Helpers ──────────────────────────────────────────────────────────────────

function invoiceNo() {
  const d = new Date();
  const date = `${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`;
  const rand = String(Math.floor(Math.random() * 9000) + 1000);
  return `POS-${date}-${rand}`;
}

// ── Store-facing routes (storeAuth) ──────────────────────────────────────────

// GET /api/pos/products?q= — search products by SKU / name from store inventory
router.get('/products', storeAuth, async (req, res) => {
  try {
    const { q } = req.query;
    const storeId = req.store.id;
    const search = `%${q || ''}%`;

    const [rows] = await db.query(`
      SELECT
        p.id as product_id, p.name as product_name,
        pv.id as variant_id, pv.sku, pv.size, pv.color,
        pv.selling_price, pv.offer_price, pv.actual_price,
        COALESCE(i.quantity, 0) as stock
      FROM product_variants pv
      JOIN products p ON pv.product_id = p.id AND p.tenant_id = pv.tenant_id
      LEFT JOIN inventory i ON i.product_variation_id = pv.id AND i.store_id = ? AND i.tenant_id = pv.tenant_id
      WHERE pv.tenant_id = ? AND pv.is_active = 1
        AND (pv.sku LIKE ? OR p.name LIKE ?)
      ORDER BY pv.sku
      LIMIT 30
    `, [storeId, req.tenantId, search, search]);

    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/pos/products/sku/:sku — exact SKU lookup (barcode scan)
router.get('/products/sku/:sku', storeAuth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        p.id as product_id, p.name as product_name,
        pv.id as variant_id, pv.sku, pv.size, pv.color,
        pv.selling_price, pv.offer_price, pv.actual_price,
        COALESCE(i.quantity, 0) as stock
      FROM product_variants pv
      JOIN products p ON pv.product_id = p.id AND p.tenant_id = pv.tenant_id
      LEFT JOIN inventory i ON i.product_variation_id = pv.id AND i.store_id = ? AND i.tenant_id = pv.tenant_id
      WHERE pv.tenant_id = ? AND pv.sku = ? AND pv.is_active = 1
      LIMIT 1
    `, [req.store.id, req.tenantId, req.params.sku]);

    if (!rows.length) return res.status(404).json({ error: 'SKU not found' });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/pos/kiosk — full product catalog with images and variants for in-store kiosk
router.get('/kiosk', storeAuth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        p.id, p.name, p.description,
        SUBSTRING_INDEX(p.images, ',', 1) as image,
        (SELECT c.name FROM categories c
         WHERE FIND_IN_SET(c.id, p.category_id) AND c.tenant_id = p.tenant_id AND c.level = 1 LIMIT 1) as category,
        JSON_ARRAYAGG(JSON_OBJECT(
          'id', pv.id, 'sku', pv.sku, 'size', pv.size, 'color', pv.color,
          'selling_price', pv.selling_price, 'offer_price', pv.offer_price,
          'stock', COALESCE(i.quantity, 0)
        )) as variants,
        MIN(COALESCE(pv.offer_price, pv.selling_price)) as min_price,
        MAX(COALESCE(pv.offer_price, pv.selling_price)) as max_price
      FROM products p
      JOIN product_variants pv ON pv.product_id = p.id AND pv.tenant_id = p.tenant_id AND pv.is_active = 1
      LEFT JOIN inventory i ON i.product_variation_id = pv.id AND i.store_id = ? AND i.tenant_id = p.tenant_id
      WHERE p.tenant_id = ? AND p.is_active = 1
      GROUP BY p.id
      ORDER BY p.name
    `, [req.store.id, req.tenantId]);

    res.json(rows.map(r => {
      const variants = typeof r.variants === 'string' ? JSON.parse(r.variants) : (r.variants || []);
      return { ...r, variants, in_stock: variants.some(v => v.stock > 0) };
    }));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/pos/barcodes — all SKUs for this store's inventory (barcode printing)
router.get('/barcodes', storeAuth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT pv.sku, pv.size, pv.color, pv.actual_price, pv.selling_price, pv.offer_price, p.name as product_name,
             COALESCE(i.quantity, 0) as stock
      FROM product_variants pv
      JOIN products p ON pv.product_id = p.id AND p.tenant_id = pv.tenant_id
      LEFT JOIN inventory i ON i.product_variation_id = pv.id AND i.store_id = ? AND i.tenant_id = pv.tenant_id
      WHERE pv.tenant_id = ? AND pv.is_active = 1 AND pv.sku IS NOT NULL AND pv.sku != ''
      ORDER BY p.name, pv.sku
    `, [req.store.id, req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/pos/sales — create offline sale, deduct inventory
router.post('/sales', storeAuth, async (req, res) => {
  const { items, customer_name, customer_phone, tax_amount = 0, discount = 0, payment_method = 'cash', notes } = req.body;
  if (!items?.length) return res.status(400).json({ error: 'No items provided' });

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    // Check stock for each item
    for (const item of items) {
      const [inv] = await conn.query(
        'SELECT quantity FROM inventory WHERE product_variation_id = ? AND store_id = ? AND tenant_id = ?',
        [item.variant_id, req.store.id, req.tenantId]
      );
      if (!inv.length || inv[0].quantity < item.quantity) {
        await conn.rollback();
        return res.status(400).json({ error: `Insufficient stock for SKU: ${item.sku}` });
      }
    }

    const subtotal = items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
    const total = subtotal + parseFloat(tax_amount) - parseFloat(discount);
    const profit = items.reduce((s, i) => s + (i.unit_price - (i.actual_price || 0)) * i.quantity, 0) - parseFloat(discount);

    const inv_no = invoiceNo();

    const [sale] = await conn.query(
      `INSERT INTO pos_sales (tenant_id, invoice_no, store_id, customer_name, customer_phone,
         subtotal, tax_amount, discount, total, profit_amount, payment_method, notes)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [req.tenantId, inv_no, req.store.id, customer_name || null, customer_phone || null,
       subtotal, tax_amount, discount, total, profit, payment_method, notes || null]
    );
    const saleId = sale.insertId;

    for (const item of items) {
      await conn.query(
        `INSERT INTO pos_sale_items (tenant_id, pos_sale_id, product_id, product_variant_id,
           product_name, sku, quantity, unit_price, actual_price, total_price)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [req.tenantId, saleId, item.product_id, item.variant_id, item.product_name,
         item.sku, item.quantity, item.unit_price, item.actual_price || 0,
         item.unit_price * item.quantity]
      );
      // Deduct inventory
      await conn.query(
        'UPDATE inventory SET quantity = quantity - ? WHERE product_variation_id = ? AND store_id = ? AND tenant_id = ?',
        [item.quantity, item.variant_id, req.store.id, req.tenantId]
      );
    }

    await conn.commit();
    res.status(201).json({ id: saleId, invoice_no: inv_no, total });
  } catch (err) {
    await conn.rollback();
    res.status(500).json({ error: err.message });
  } finally {
    conn.release();
  }
});

// GET /api/pos/sales — store's own sale history
router.get('/sales', storeAuth, async (req, res) => {
  try {
    const { date } = req.query;
    let where = 'ps.tenant_id = ? AND ps.store_id = ?';
    const params = [req.tenantId, req.store.id];
    if (date) { where += ' AND DATE(ps.created_at) = ?'; params.push(date); }

    const [rows] = await db.query(`
      SELECT ps.*, s.name as store_name,
        (SELECT JSON_ARRAYAGG(JSON_OBJECT(
          'product_name', psi.product_name, 'sku', psi.sku,
          'quantity', psi.quantity, 'unit_price', psi.unit_price, 'total_price', psi.total_price
        )) FROM pos_sale_items psi WHERE psi.pos_sale_id = ps.id AND psi.tenant_id = ps.tenant_id) as items
      FROM pos_sales ps
      JOIN stores s ON ps.store_id = s.id AND s.tenant_id = ps.tenant_id
      WHERE ${where}
      ORDER BY ps.created_at DESC
    `, params);

    res.json(rows.map(r => ({
      ...r, items: typeof r.items === 'string' ? JSON.parse(r.items) : (r.items || [])
    })));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/pos/sales/:id — single sale with items
router.get('/sales/:id', storeAuth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM pos_sales WHERE id = ? AND store_id = ? AND tenant_id = ?', [req.params.id, req.store.id, req.tenantId]);
    if (!rows.length) return res.status(404).json({ error: 'Sale not found' });
    const [items] = await db.query('SELECT * FROM pos_sale_items WHERE pos_sale_id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ ...rows[0], items });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/pos/orders — online orders for this store
router.get('/orders', storeAuth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        ps.order_no, MIN(ps.date) as date,
        ps.payment_statu as status, ps.order_status,
        SUM(ps.sell_price * ps.quantity) as total,
        ps.shipping_name, ps.shipping_city, ps.shipping_phone,
        JSON_ARRAYAGG(JSON_OBJECT(
          'product_name', p.name, 'quantity', ps.quantity,
          'price', ps.sell_price, 'sku', pv.sku
        )) as items
      FROM product_sale ps
      LEFT JOIN products p ON ps.product_id = p.id AND p.tenant_id = ps.tenant_id
      LEFT JOIN product_variants pv ON ps.product_variant_id = pv.id AND pv.tenant_id = ps.tenant_id
      WHERE ps.tenant_id = ? AND ps.store_id = ?
      GROUP BY ps.order_no, ps.payment_statu, ps.order_status, ps.shipping_name, ps.shipping_city, ps.shipping_phone
      ORDER BY date DESC
      LIMIT 100
    `, [req.tenantId, req.store.id]);

    res.json(rows.map(r => ({
      ...r, items: typeof r.items === 'string' ? JSON.parse(r.items) : (r.items || [])
    })));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Admin-facing routes (admin auth) ─────────────────────────────────────────

// GET /api/pos/admin/sales — all offline sales across stores
router.get('/admin/sales', auth, async (req, res) => {
  try {
    const { store_id, month, year } = req.query;
    let where = 'ps.tenant_id = ?';
    const params = [req.tenantId];
    if (store_id) { where += ' AND ps.store_id = ?'; params.push(store_id); }
    if (month && year) {
      where += ' AND MONTH(ps.created_at) = ? AND YEAR(ps.created_at) = ?';
      params.push(month, year);
    }

    const [rows] = await db.query(`
      SELECT ps.*, s.name as store_name,
        (SELECT JSON_ARRAYAGG(JSON_OBJECT(
          'product_name', psi.product_name, 'sku', psi.sku,
          'quantity', psi.quantity, 'unit_price', psi.unit_price, 'total_price', psi.total_price
        )) FROM pos_sale_items psi WHERE psi.pos_sale_id = ps.id AND psi.tenant_id = ps.tenant_id) as items
      FROM pos_sales ps
      JOIN stores s ON ps.store_id = s.id AND s.tenant_id = ps.tenant_id
      WHERE ${where}
      ORDER BY ps.created_at DESC
    `, params);

    res.json(rows.map(r => ({
      ...r, items: typeof r.items === 'string' ? JSON.parse(r.items) : (r.items || [])
    })));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
