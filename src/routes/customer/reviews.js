const router = require('express').Router();
const db = require('../../config/db');
const customerAuth = require('../../middleware/customerAuth');

// POST / — submit a review (customer must be logged in)
router.post('/', customerAuth, async (req, res) => {
  try {
    const { product_id, rating, title, body } = req.body;
    if (!product_id || !rating) return res.status(400).json({ error: 'product_id and rating required' });
    if (rating < 1 || rating > 5) return res.status(400).json({ error: 'Rating must be 1–5' });

    // Check if customer has purchased this product (verified purchase)
    const [purchases] = await db.query(
      'SELECT id FROM product_sale WHERE tenant_id = ? AND customer_id = ? AND product_id = ? AND payment_statu = "paid" LIMIT 1',
      [req.tenantId, req.customer.id, product_id]
    );
    const is_verified_purchase = purchases.length > 0;

    // One review per customer per product
    const [existing] = await db.query(
      'SELECT id FROM product_ratings WHERE tenant_id = ? AND product_id = ? AND customer_id = ?',
      [req.tenantId, product_id, req.customer.id]
    );

    if (existing[0]) {
      await db.query(
        'UPDATE product_ratings SET rating = ?, title = ?, body = ?, is_verified_purchase = ? WHERE id = ? AND tenant_id = ?',
        [rating, title || '', body || '', is_verified_purchase, existing[0].id, req.tenantId]
      );
      return res.json({ id: existing[0].id, updated: true });
    }

    const [result] = await db.query(
      'INSERT INTO product_ratings (tenant_id, product_id, customer_id, rating, title, body, is_verified_purchase) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [req.tenantId, product_id, req.customer.id, rating, title || '', body || '', is_verified_purchase]
    );
    res.json({ id: result.insertId, updated: false });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
