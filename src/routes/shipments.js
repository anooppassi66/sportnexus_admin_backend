const router = require('express').Router();
const crypto = require('crypto');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { getTenantEasyship } = require('../config/shipping');

const EASYSHIP_URL = process.env.EASYSHIP_API_URL || 'https://api.easyship.com';

const STATE_LABELS = {
  created:            'Shipment Created',
  pending:            'Pending',
  label_generated:    'Label Generated',
  failed_pickup:      'Failed Pickup',
  picked_up:          'Picked Up',
  in_transit:         'In Transit',
  out_for_delivery:   'Out for Delivery',
  delivery_attempted: 'Delivery Attempted',
  delivered:          'Delivered',
  returning:          'Return in Progress',
  returned:           'Returned',
  lost:               'Lost in Transit',
  damaged:            'Damaged',
};

function buildStatusPayload(row) {
  return {
    order_no:             row.order_no,
    easyship_shipment_id: row.easyship_shipment_id,
    tracking_state:       row.tracking_state,
    tracking_state_label: STATE_LABELS[row.tracking_state] || row.tracking_state,
    tracking_page_url:    row.tracking_page_url,
    courier_name:         row.courier_name,
    tracking_number:      row.tracking_number,
    estimated_delivery:   row.estimated_delivery,
    checkpoints:          row.checkpoints || [],
    last_synced:          row.last_synced,
  };
}

async function fetchEasyshipTracking(apiKey, easyshipShipmentId) {
  const res = await fetch(
    `${EASYSHIP_URL}/2024-09/shipments/${easyshipShipmentId}/trackings`,
    { headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' } }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `Easyship API error ${res.status}`);
  }
  return res.json();
}

// ─────────────────────────────────────────────────────────────────────────────
// WEBHOOK — must be defined BEFORE any parameterised routes so /:order_no
// doesn't swallow it. Uses raw body for HMAC verification.
// Each tenant registers its own URL in its Easyship dashboard (shown in admin Settings):
//   POST /api/shipments/webhook/easyship/<tenant slug>
// Webhooks arrive without a tenant host, so the slug in the URL identifies the tenant.
// ─────────────────────────────────────────────────────────────────────────────
// Raw body is captured by app.js via express.json({ verify }) and available as req.rawBody
router.post('/webhook/easyship/:slug', async (req, res) => {
    try {
      const [tenants] = await db.unscoped.query('SELECT id FROM tenants WHERE slug = ?', [req.params.slug]);
      if (!tenants[0]) return res.status(404).json({ error: 'Unknown store' });
      const tenantId = tenants[0].id;

      // ── Verify HMAC-SHA256 signature with this tenant's secret ──
      // Unsigned webhooks are refused: anyone could otherwise rewrite tracking states.
      const webhookSecret = (await getTenantEasyship(tenantId))?.webhookSecret;
      if (!webhookSecret) return res.status(401).json({ error: 'Webhook secret not configured for this store' });
      const signature = req.headers['x-easyship-signature'] || req.headers['x-hub-signature-256'] || '';
      const expected = 'sha256=' + crypto.createHmac('sha256', webhookSecret).update(req.rawBody || '').digest('hex');
      try {
        if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
          console.warn('[Easyship webhook] Invalid signature — rejected');
          return res.status(401).json({ error: 'Invalid signature' });
        }
      } catch {
        return res.status(401).json({ error: 'Invalid signature' });
      }

      const event = req.body; // already parsed by express.json()

      // Easyship event shape:
      // { event: "shipment.tracking.statuschanged", data: { shipment: { easyship_shipment_id }, tracking: {...} } }
      if (!event || typeof event !== 'object') return res.json({ received: true });
      const shipmentId = event?.data?.shipment?.easyship_shipment_id
        || event?.shipment?.easyship_shipment_id
        || event?.easyship_shipment_id;

      if (!shipmentId) {
        console.log('[Easyship webhook] No shipment ID in payload — ignored');
        return res.json({ received: true });
      }

      const tracking    = event?.data?.tracking || event?.tracking || {};
      const state       = tracking.tracking_state || tracking.status || '';
      const pageUrl     = tracking.tracking_page_url || '';
      const courierName = tracking.courier?.name || '';
      const trackingNo  = tracking.courier?.tracking_number || '';
      const estimated   = tracking.estimated_delivery_date || null;
      const checkpoints = tracking.checkpoints || [];

      if (state) {
        const [result] = await db.query(
          `UPDATE order_shipments
           SET tracking_state = ?, tracking_page_url = ?, courier_name = ?,
               tracking_number = ?, estimated_delivery = ?, checkpoints = ?, last_synced = NOW()
           WHERE easyship_shipment_id = ? AND tenant_id = ?`,
          [state, pageUrl, courierName, trackingNo, estimated, JSON.stringify(checkpoints), shipmentId, tenantId]
        );
        console.log(`[Easyship webhook] ${event.event || 'event'} → ${shipmentId} → ${state} (${result.affectedRows} row updated)`);
      }

      res.json({ received: true });
    } catch (err) {
      console.error('[Easyship webhook] Error:', err.message);
      res.status(500).json({ error: err.message });
    }
  }
);

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN ROUTES (require JWT)
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/shipments/:order_no — fetch stored shipment record
router.get('/:order_no', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM order_shipments WHERE order_no = ? AND tenant_id = ?', [req.params.order_no, req.tenantId]);
    if (!rows[0]) return res.json(null);
    res.json(buildStatusPayload(rows[0]));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/shipments/:order_no — admin links easyship_shipment_id to an order
router.post('/:order_no', auth, async (req, res) => {
  try {
    const { easyship_shipment_id, tracking_number, courier_name } = req.body;
    if (!easyship_shipment_id?.trim()) return res.status(400).json({ error: 'easyship_shipment_id is required' });

    await db.query(
      `INSERT INTO order_shipments (tenant_id, order_no, easyship_shipment_id, tracking_number, courier_name)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         easyship_shipment_id = VALUES(easyship_shipment_id),
         tracking_number      = VALUES(tracking_number),
         courier_name         = VALUES(courier_name)`,
      [req.tenantId, req.params.order_no, easyship_shipment_id.trim(), tracking_number || '', courier_name || '']
    );
    res.json({ message: 'Shipment saved' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/shipments/:order_no/refresh — live pull from Easyship, cache result
router.post('/:order_no/refresh', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM order_shipments WHERE order_no = ? AND tenant_id = ?', [req.params.order_no, req.tenantId]);
    if (!rows[0]?.easyship_shipment_id) {
      return res.status(404).json({ error: 'No Easyship shipment linked to this order' });
    }

    const apiKey = (await getTenantEasyship(req.tenantId))?.apiKey;
    if (!apiKey) return res.status(400).json({ error: 'Easyship is not set up for this store. Add your API key under Settings.' });

    const data = await fetchEasyshipTracking(apiKey, rows[0].easyship_shipment_id);
    const tracking    = data.tracking || data;
    const state       = tracking.tracking_state || tracking.status || 'created';
    const pageUrl     = tracking.tracking_page_url || '';
    const courierName = tracking.courier?.name || rows[0].courier_name || '';
    const trackingNo  = tracking.courier?.tracking_number || rows[0].tracking_number || '';
    const estimated   = tracking.estimated_delivery_date || null;
    const checkpoints = tracking.checkpoints || tracking.events || [];

    await db.query(
      `UPDATE order_shipments
       SET tracking_state = ?, tracking_page_url = ?, courier_name = ?,
           tracking_number = ?, estimated_delivery = ?, checkpoints = ?, last_synced = NOW()
       WHERE order_no = ? AND tenant_id = ?`,
      [state, pageUrl, courierName, trackingNo, estimated, JSON.stringify(checkpoints), req.params.order_no, req.tenantId]
    );

    res.json({
      order_no:             req.params.order_no,
      easyship_shipment_id: rows[0].easyship_shipment_id,
      tracking_state:       state,
      tracking_state_label: STATE_LABELS[state] || state,
      tracking_page_url:    pageUrl,
      courier_name:         courierName,
      tracking_number:      trackingNo,
      estimated_delivery:   estimated,
      checkpoints,
      last_synced:          new Date().toISOString(),
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC ROUTE — no auth, used by customer-facing app
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/shipments/:order_no/status (also accessible at /api/customer/tracking/:order_no/status)
router.get('/:order_no/status', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM order_shipments WHERE order_no = ? AND tenant_id = ?', [req.params.order_no, req.tenantId]);
    if (!rows[0]) return res.json(null);
    res.json(buildStatusPayload(rows[0]));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
