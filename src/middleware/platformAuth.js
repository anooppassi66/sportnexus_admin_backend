const jwt = require('jsonwebtoken');

// Super admins manage tenants. Their tokens carry no tenant_id, so the tenant
// middlewares reject them, and tenant tokens are rejected here.
module.exports = function platformAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return res.status(401).json({ error: 'Authentication required' });
  try {
    const payload = jwt.verify(header.slice(7), process.env.JWT_SECRET);
    if (payload.type !== 'platform') return res.status(403).json({ error: 'Super admin access only' });
    req.superAdmin = payload;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
};
