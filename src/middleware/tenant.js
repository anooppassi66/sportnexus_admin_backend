const db = require('../config/db');

// Hosts look like <slug>.<PLATFORM_DOMAIN>. Browsers call the API from that host, so
// clients send it as X-Tenant-Host; when the API itself sits behind the tenant host
// (e.g. Nginx proxying /api) the Host header carries it instead.
// Hosts with no tenant sub-domain (a bare IP, the platform domain itself) fall back to
// DEFAULT_TENANT_SLUG so the existing single-store deployment keeps working.
function slugFromHost(host) {
  const hostname = (host || '').split(':')[0].toLowerCase();
  const base = (process.env.PLATFORM_DOMAIN || '').toLowerCase();
  if (base && hostname.endsWith(`.${base}`)) {
    const sub = hostname.slice(0, -(base.length + 1));
    if (sub && !sub.includes('.')) return sub;
  }
  return process.env.DEFAULT_TENANT_SLUG || null;
}

const CACHE_MS = 30 * 1000;
const cache = new Map(); // slug -> { tenant, at }

async function findTenant(slug) {
  const hit = cache.get(slug);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.tenant;
  const [rows] = await db.unscoped.query('SELECT id, name, slug, status, contact_email FROM tenants WHERE slug = ?', [slug]);
  const tenant = rows[0] || null;
  cache.set(slug, { tenant, at: Date.now() });
  return tenant;
}

function clearTenantCache() {
  cache.clear();
}

async function resolveTenant(req, res, next) {
  try {
    // The admin panel has one common address for every store, so it names the store it is
    // signed in to (X-Tenant-Slug); its tokens still only work for that store (middleware/auth.js).
    const slug = req.get('x-tenant-slug') || slugFromHost(req.get('x-tenant-host') || req.get('host'));
    const tenant = slug ? await findTenant(slug) : null;
    if (!tenant) return res.status(404).json({ error: 'Store not found', code: 'TENANT_NOT_FOUND' });
    if (tenant.status !== 'active') {
      return res.status(503).json({ error: 'This store is currently unavailable', code: 'TENANT_SUSPENDED' });
    }
    req.tenant = tenant;
    req.tenantId = tenant.id;
    next();
  } catch (err) { next(err); }
}

module.exports = { resolveTenant, clearTenantCache };
