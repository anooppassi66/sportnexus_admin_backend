const crypto = require('crypto');

// AES-256-GCM encryption for secrets kept in the database (tenants' Stripe secret keys).
// SECRETS_ENCRYPTION_KEY is 32 random bytes, base64-encoded:
//   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
// It must never change once secrets are stored, or they can no longer be read.
function key() {
  const k = Buffer.from(process.env.SECRETS_ENCRYPTION_KEY || '', 'base64');
  if (k.length !== 32) throw new Error('SECRETS_ENCRYPTION_KEY must be set to 32 base64-encoded bytes');
  return k;
}

function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(b => b.toString('base64')).join('.');
}

function decrypt(stored) {
  const [iv, tag, data] = stored.split('.').map(s => Buffer.from(s, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

module.exports = { encrypt, decrypt };
