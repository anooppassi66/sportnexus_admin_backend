// Platform console API for super admins: create and manage tenants.
// These routes are not tied to a tenant, so they use db.unscoped for cross-tenant reads.
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const platformAuth = require('../middleware/platformAuth');
const { clearTenantCache } = require('../middleware/tenant');

// Sub-domains that must never be handed to a tenant.
const RESERVED_SLUGS = ['admin', 'api', 'app', 'help', 'mail', 'platform', 'static', 'status', 'support', 'www'];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
const STATUSES = ['active', 'suspended'];

// Rows the storefront and admin expect to exist for every tenant.
const HOMEPAGE_SECTIONS = ['shop_by_department', 'essentials', 'shoes', 'featured_brand', 'other_departments'];

function withUrls(tenant) {
  const fill = tpl => (tpl ? tpl.replace('{slug}', tenant.slug) : null);
  return {
    ...tenant,
    storefront_url: fill(process.env.STOREFRONT_URL_TEMPLATE),
    admin_url: fill(process.env.ADMIN_URL_TEMPLATE),
  };
}

const TENANT_SELECT = `
  SELECT t.*,
    (SELECT u.email FROM users u WHERE u.tenant_id = t.id AND u.role_id = 1 ORDER BY u.id LIMIT 1) AS admin_email,
    (SELECT COUNT(*) FROM products p WHERE p.tenant_id = t.id) AS product_count,
    (SELECT COUNT(DISTINCT ps.order_no) FROM product_sale ps WHERE ps.tenant_id = t.id) AS order_count,
    (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id AND u.role_id = 3) AS customer_count
  FROM tenants t`;

router.post('/auth/login', async (req, res) => {
  console.log('auth api for super admin')
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    const [rows] = await db.unscoped.query('SELECT * FROM super_admins WHERE email = ? AND is_active = 1', [email]);
    const admin = rows[0];
    console.log('admin', admin);
    if (!admin || !await bcrypt.compare(password, admin.password_hash)) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    console.log('admin authenticated', admin);

    const token = jwt.sign(
      { id: admin.id, email: admin.email, type: 'platform' },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN }
    );
    res.json({ token, user: { id: admin.id, name: admin.name, email: admin.email } });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/tenants', platformAuth, async (req, res) => {
  try {
    const [rows] = await db.unscoped.query(`${TENANT_SELECT} ORDER BY t.created_at DESC`);
    res.json(rows.map(withUrls));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/tenants/:id', platformAuth, async (req, res) => {
  try {
    const [rows] = await db.unscoped.query(`${TENANT_SELECT} WHERE t.id = ?`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Tenant not found' });
    res.json(withUrls(rows[0]));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Create a tenant together with its first admin user and default settings.
router.post('/tenants', platformAuth, async (req, res) => {
  const { name, slug, contact_email, admin_name, admin_email, admin_password } = req.body;
  const cleanSlug = String(slug || '').trim().toLowerCase();

  if (!name?.trim() || !admin_name?.trim() || !admin_email?.trim()) {
    return res.status(400).json({ error: 'Store name, admin name and admin email are required' });
  }
  if (!SLUG_RE.test(cleanSlug)) {
    return res.status(400).json({ error: 'Sub-domain must be 3-30 lowercase letters, digits or hyphens, and cannot start or end with a hyphen' });
  }
  if (RESERVED_SLUGS.includes(cleanSlug)) return res.status(400).json({ error: `"${cleanSlug}" is reserved` });
  if (!admin_password || admin_password.length < 8) {
    return res.status(400).json({ error: 'Admin password must be at least 8 characters' });
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [result] = await conn.query(
      "INSERT INTO tenants (name, slug, status, contact_email) VALUES (?, ?, 'active', ?)",
      [name.trim(), cleanSlug, contact_email?.trim() || admin_email.trim()]
    );
    const tenantId = result.insertId;

    await conn.query('INSERT INTO settings (tenant_id, margin) VALUES (?, 0)', [tenantId]);
    await conn.query(
      'INSERT INTO homepage_sections (tenant_id, section_key) VALUES ?',
      [HOMEPAGE_SECTIONS.map(key => [tenantId, key])]
    );

    const [first, ...rest] = admin_name.trim().split(/\s+/);
    await conn.query(
      'INSERT INTO users (tenant_id, name, first_name, last_name, email, password_hash, role_id) VALUES (?, ?, ?, ?, ?, ?, 1)',
      [tenantId, admin_name.trim(), first.slice(0, 20), rest.join(' ').slice(0, 20), admin_email.trim(), await bcrypt.hash(admin_password, 10)]
    );

    await conn.commit();
    clearTenantCache();

    const [rows] = await db.unscoped.query(`${TENANT_SELECT} WHERE t.id = ?`, [tenantId]);
    res.status(201).json(withUrls(rows[0]));
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: `Sub-domain "${cleanSlug}" is already taken` });
    res.status(500).json({ error: err.message });
  } finally {
    conn.release();
  }
});

// The slug is fixed once created: it is the tenant's address and changing it would break their links.
router.put('/tenants/:id', platformAuth, async (req, res) => {
  try {
    const { name, contact_email } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Store name is required' });
    const [result] = await db.unscoped.query(
      'UPDATE tenants SET name = ?, contact_email = ? WHERE id = ?',
      [name.trim(), contact_email?.trim() || null, req.params.id]
    );
    if (!result.affectedRows) return res.status(404).json({ error: 'Tenant not found' });
    clearTenantCache();
    res.json({ message: 'Tenant updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/tenants/:id/status', platformAuth, async (req, res) => {
  try {
    const { status } = req.body;
    if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    const [result] = await db.unscoped.query('UPDATE tenants SET status = ? WHERE id = ?', [status, req.params.id]);
    if (!result.affectedRows) return res.status(404).json({ error: 'Tenant not found' });
    clearTenantCache();
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
