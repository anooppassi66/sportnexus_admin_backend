const jwt = require('jsonwebtoken');

module.exports = (req, res, next) => {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorised' });
  try {
    const payload = jwt.verify(auth.slice(7), process.env.JWT_SECRET);
    if (payload.role !== 'store') return res.status(403).json({ error: 'Store access only' });
    if (payload.tenant_id !== req.tenantId) return res.status(401).json({ error: 'Token does not belong to this store' });
    req.store = payload; // { id, email, role, tenant_id }
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
};
