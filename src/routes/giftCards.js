const express = require("express");
const router = express.Router();
const db = require("../config/db");
const auth = require("../middleware/auth");
const jwt = require("jsonwebtoken");
const { getTenantStripe, toStripeAmount } = require("../config/payments");

function optionalCustomerAuth(req) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  try {
    const payload = jwt.verify(header.slice(7), process.env.JWT_SECRET);
    return payload.type === "customer" && payload.tenant_id === req.tenantId ? payload : null;
  } catch { return null; }
}

// Codes start with the store's sub-domain, e.g. PAPAS-K3S2-UMB7-T9GV (prefix capped to fit the 25-char column).
function generateCode(slug) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const seg = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  const prefix = slug.toUpperCase().slice(0, 10).replace(/-+$/, "");
  return `${prefix}-${seg()}-${seg()}-${seg()}`;
}

// Public — start a gift card purchase. The card is created unpaid; its code is only
// released by /:id/confirm once Stripe reports the payment succeeded.
router.post("/purchase", async (req, res) => {
  try {
    const { amount, purchaser_name, purchaser_email, recipient_name, recipient_email, message, for_self } = req.body;
    const VALID = [25, 50, 75, 100, 150, 200, 250];
    if (!VALID.includes(Number(amount))) return res.status(400).json({ error: "Invalid gift card amount" });
    if (!purchaser_email) return res.status(400).json({ error: "Your email is required" });

    const gateway = await getTenantStripe(req.tenantId);
    if (!gateway) return res.status(400).json({ error: "This store isn't accepting online payments yet" });

    let code;
    for (let i = 0; i < 10; i++) {
      const candidate = generateCode(req.tenant.slug);
      const [ex] = await db.query("SELECT id FROM gift_cards WHERE tenant_id = ? AND code = ?", [req.tenantId, candidate]);
      if (!ex.length) { code = candidate; break; }
    }
    if (!code) return res.status(500).json({ error: "Could not generate unique code" });

    const expires = new Date();
    expires.setFullYear(expires.getFullYear() + 2);

    const customer = optionalCustomerAuth(req);

    // Payment first, so a Stripe failure leaves no half-created card behind.
    const intent = await gateway.stripe.paymentIntents.create({
      amount: toStripeAmount(Math.round(Number(amount) * 100), gateway.currency),
      currency: gateway.currency,
      metadata: { purpose: "gift_card", gift_card_code: code },
    });

    const [result] = await db.query(
      `INSERT INTO gift_cards (tenant_id, customer_id, code, amount, balance, purchaser_name, purchaser_email, recipient_name, recipient_email, message, expires_at, payment_status, stripe_payment_intent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [
        req.tenantId,
        customer?.id || null,
        code, amount, amount,
        purchaser_name || "", purchaser_email,
        for_self ? (purchaser_name || "") : (recipient_name || ""),
        for_self ? purchaser_email : (recipient_email || purchaser_email),
        message || "",
        expires.toISOString().split("T")[0],
        intent.id,
      ]
    );

    res.json({ id: result.insertId, client_secret: intent.client_secret, amount: Number(amount) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Public — after the browser confirms the card payment: check it with Stripe, then release
// the code. The client_secret proves the caller is the purchaser (only they received it).
router.post("/:id/confirm", async (req, res) => {
  try {
    const [rows] = await db.query(
      "SELECT id, code, amount, payment_status, stripe_payment_intent FROM gift_cards WHERE id = ? AND tenant_id = ?",
      [req.params.id, req.tenantId]
    );
    const gc = rows[0];
    if (!gc?.stripe_payment_intent) return res.status(404).json({ error: "Gift card not found" });

    const gateway = await getTenantStripe(req.tenantId);
    if (!gateway) return res.status(400).json({ error: "This store isn't accepting online payments yet" });
    const intent = await gateway.stripe.paymentIntents.retrieve(gc.stripe_payment_intent);
    if (!req.body.client_secret || intent.client_secret !== req.body.client_secret) {
      return res.status(404).json({ error: "Gift card not found" });
    }
    if (intent.status !== "succeeded") return res.status(402).json({ error: "Payment has not been completed" });

    if (gc.payment_status !== "paid") {
      await db.query("UPDATE gift_cards SET payment_status = 'paid' WHERE id = ? AND tenant_id = ?", [gc.id, req.tenantId]);
    }
    res.json({ success: true, code: gc.code, amount: Number(gc.amount) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Public — validate a gift card code
router.post("/validate", async (req, res) => {
  const code = (req.body.code || "").toUpperCase().trim();
  if (!code) return res.status(400).json({ error: "Code required" });

  const [rows] = await db.query(
    "SELECT id, code, amount, balance, expires_at, is_active FROM gift_cards WHERE tenant_id = ? AND code = ? AND payment_status = 'paid'",
    [req.tenantId, code]
  );
  if (!rows.length) return res.status(404).json({ error: "Gift card not found" });
  const gc = rows[0];
  if (!gc.is_active) return res.status(400).json({ error: "This gift card has been deactivated" });
  if (Number(gc.balance) <= 0) return res.status(400).json({ error: "This gift card has no remaining balance" });
  if (gc.expires_at && new Date(gc.expires_at) < new Date()) return res.status(400).json({ error: "This gift card has expired" });

  res.json({ valid: true, balance: Number(gc.balance), original_amount: Number(gc.amount) });
});

// Internal — redeem (called from customer orders route)
async function redeemGiftCard(tenantId, code, amountToRedeem) {
  const [rows] = await db.query(
    "SELECT id, balance, is_active FROM gift_cards WHERE tenant_id = ? AND code = ? AND payment_status = 'paid'",
    [tenantId, code.toUpperCase().trim()]
  );
  if (!rows.length) throw new Error("Gift card not found");
  const gc = rows[0];
  if (!gc.is_active || Number(gc.balance) <= 0) throw new Error("Gift card unavailable");

  const toDeduct = Math.min(Number(amountToRedeem), Number(gc.balance));
  await db.query("UPDATE gift_cards SET balance = balance - ? WHERE id = ? AND tenant_id = ?", [toDeduct, gc.id, tenantId]);
  return toDeduct;
}

router.redeemGiftCard = redeemGiftCard;

// Admin — list all
router.get("/", auth, async (req, res) => {
  try {
    const [rows] = await db.query("SELECT * FROM gift_cards WHERE tenant_id = ? AND payment_status = 'paid' ORDER BY created_at DESC", [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin — toggle
router.patch("/:id/toggle", auth, async (req, res) => {
  try {
    await db.query("UPDATE gift_cards SET is_active = NOT is_active WHERE id = ? AND tenant_id = ?", [req.params.id, req.tenantId]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
