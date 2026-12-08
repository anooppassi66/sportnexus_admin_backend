const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');
const makeUploader = require('../middleware/upload');
const { fileUrl } = makeUploader;

const upload = makeUploader('banners');

router.get('/', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM banners WHERE tenant_id = ? ORDER BY sort_order ASC', [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM banners WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    if (!rows[0]) return res.status(404).json({ error: 'Banner not found' });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, upload.single('image'), async (req, res) => {
  try {
    const { title, link, sort_order } = req.body;
    if (!req.file) return res.status(400).json({ error: 'Image required' });
    const image = fileUrl(req.file);
    const [result] = await db.query(
      'INSERT INTO banners (tenant_id, title, image, link, sort_order) VALUES (?, ?, ?, ?, ?)',
      [req.tenantId, title, image, link, sort_order || 0]
    );
    res.status(201).json({ id: result.insertId, message: 'Banner created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, upload.single('image'), async (req, res) => {
  try {
    const { title, link, sort_order } = req.body;
    let query = 'UPDATE banners SET title=?, link=?, sort_order=?';
    const params = [title, link, sort_order || 0];
    if (req.file) { query += ', image=?'; params.push(fileUrl(req.file)); }
    query += ' WHERE id=? AND tenant_id=?';
    params.push(req.params.id, req.tenantId);
    await db.query(query, params);
    res.json({ message: 'Banner updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE banners SET is_active = NOT is_active WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/:id', auth, async (req, res) => {
  try {
    await db.query('DELETE FROM banners WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Banner deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
