const jwt = require('jsonwebtoken');

function authMiddleware(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Access token required' });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.tenant_id !== req.tenantId) return res.status(401).json({ error: 'Token does not belong to this store' });
    // Shopper and POS store tokens are signed with the same secret; they must not reach admin routes.
    if (decoded.type || ['customer', 'store'].includes(decoded.role)) return res.status(403).json({ error: 'Admin access only' });
    req.user = decoded;
    next();
  } catch {
    res.status(403).json({ error: 'Invalid or expired token' });
  }
}

module.exports = authMiddleware;
