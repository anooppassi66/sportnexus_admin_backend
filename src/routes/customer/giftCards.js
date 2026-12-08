const express = require("express");
const router = express.Router();
const db = require("../../config/db");
const customerAuth = require("../../middleware/customerAuth");

// GET / — all gift cards linked to this customer (purchased or received)
router.get("/", customerAuth, async (req, res) => {
  try {
    const email = req.customer.email;
    const id = req.customer.id;

    const [rows] = await db.query(
      `SELECT id, code, amount, balance, purchaser_name, purchaser_email,
              recipient_name, recipient_email, message, is_active, created_at, expires_at,
              CASE
                WHEN customer_id = ? OR purchaser_email = ? THEN 'purchased'
                ELSE 'received'
              END AS card_type
       FROM gift_cards
       WHERE tenant_id = ? AND payment_status = 'paid' AND (customer_id = ? OR purchaser_email = ? OR recipient_email = ?)
       ORDER BY created_at DESC`,
      [id, email, req.tenantId, id, email, email]
    );

    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
