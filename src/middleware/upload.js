const multer = require('multer');
const path = require('path');
const fs = require('fs');

const UPLOADS_ROOT = path.join(__dirname, '..', 'uploads');

// Files are kept per tenant: uploads/<tenant_id>/<subdir>/<file>
function makeUploader(subdir) {
  const storage = multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(UPLOADS_ROOT, String(req.tenantId), subdir);
      fs.mkdir(dir, { recursive: true }, err => cb(err, dir));
    },
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname);
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`);
    },
  });

  return multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      const allowed = /jpeg|jpg|png|webp|gif/;
      const ok = allowed.test(path.extname(file.originalname).toLowerCase()) &&
                 allowed.test(file.mimetype);
      cb(ok ? null : new Error('Only image files are allowed'), ok);
    },
  });
}

// Public URL path stored in the DB for an uploaded file, e.g. /uploads/3/brands/123.jpg
makeUploader.fileUrl = file => '/uploads/' + path.relative(UPLOADS_ROOT, file.path).split(path.sep).join('/');

module.exports = makeUploader;
