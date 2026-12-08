const jwt = require('jsonwebtoken');

module.exports = function customerAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return res.status(401).json({ error: 'Authentication required' });
  try {
    const payload = jwt.verify(header.slice(7), process.env.JWT_SECRET);
    if (payload.type !== 'customer') return res.status(403).json({ error: 'Customer access only' });
    if (payload.tenant_id !== req.tenantId) return res.status(401).json({ error: 'Token does not belong to this store' });
    req.customer = payload;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
};
