const express = require("express");
const router = express.Router();
const db = require("../config/db");
const auth = require("../middleware/auth");

// Public — subscribe
router.post("/subscribe", async (req, res) => {
  const { email } = req.body;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Invalid email address" });
  }
  try {
    await db.query(
      "INSERT INTO newsletter_subscribers (tenant_id, email) VALUES (?, ?) ON DUPLICATE KEY UPDATE is_active = 1, subscribed_at = NOW()",
      [req.tenantId, email.toLowerCase().trim()]
    );
    res.json({ message: "Subscribed successfully" });
  } catch (err) {
    res.status(500).json({ error: "Subscription failed" });
  }
});

// Admin — list subscribers
router.get("/", auth, async (req, res) => {
  try {
    const [rows] = await db.query(
      "SELECT id, email, subscribed_at, is_active FROM newsletter_subscribers WHERE tenant_id = ? ORDER BY subscribed_at DESC",
      [req.tenantId]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin — toggle active
router.patch("/:id/toggle", auth, async (req, res) => {
  try {
    await db.query(
      "UPDATE newsletter_subscribers SET is_active = NOT is_active WHERE id = ? AND tenant_id = ?",
      [req.params.id, req.tenantId]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin — delete
router.delete("/:id", auth, async (req, res) => {
  try {
    await db.query("DELETE FROM newsletter_subscribers WHERE id = ? AND tenant_id = ?", [req.params.id, req.tenantId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
