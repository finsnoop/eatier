/**
 * File Upload Routes
 * Image/video upload endpoint for ads, profiles, businesses, and menus.
 *
 * SECURITY:
 *  - Every endpoint requires an authenticated user.
 *  - The category is checked before multer writes anything to disk.
 *  - File contents are checked against their declared type (magic bytes), so a
 *    script or HTML file renamed to .jpg is rejected and removed.
 *  - Each upload is recorded with its owner; only the owner or an admin may delete it.
 *  - Listing a whole category is admin-only.
 */

const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const rateLimit = require('express-rate-limit');
const { v4: uuidv4 } = require('uuid');
const pool = require('../config/database');
const { authenticateToken, requireAdmin } = require('../middleware/auth');

const isVercel = process.env.VERCEL === '1' || process.env.VERCEL === 'true';
const UPLOAD_ROOT = path.join(__dirname, '..', 'uploads');
const UPLOAD_CATEGORIES = ['ads', 'profiles', 'businesses', 'menus', 'posts'];

if (!isVercel) {
  [...UPLOAD_CATEGORIES, 'temp'].forEach(dir => {
    const dirPath = path.join(UPLOAD_ROOT, dir);
    if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
  });
}

const ALLOWED_MIME_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/webm': 'webm'
};

const FILE_SIZE_LIMITS = {
  image: 10 * 1024 * 1024,
  video: 100 * 1024 * 1024
};

// Check the first bytes of a file against the signature of its declared type.
function matchesSignature(filePath, mimeType) {
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(16);
  try { fs.readSync(fd, buf, 0, 16, 0); } finally { fs.closeSync(fd); }
  switch (mimeType) {
    case 'image/jpeg': return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case 'image/png': return buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/gif': return buf.slice(0, 4).toString('ascii') === 'GIF8';
    case 'image/webp': return buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
    case 'video/mp4': return buf.slice(4, 8).toString('ascii') === 'ftyp';
    case 'video/webm': return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    default: return false;
  }
}

const removeQuietly = (filePath) => { try { fs.unlinkSync(filePath); } catch (_) { /* already gone */ } };

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(UPLOAD_ROOT, req.params.category)),
  filename: (req, file, cb) => cb(null, `${uuidv4()}.${ALLOWED_MIME_TYPES[file.mimetype]}`)
});

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    if (ALLOWED_MIME_TYPES[file.mimetype]) return cb(null, true);
    cb(new Error(`Invalid file type. Allowed: ${Object.keys(ALLOWED_MIME_TYPES).join(', ')}`), false);
  },
  limits: { fileSize: FILE_SIZE_LIMITS.video, files: 10, fields: 20 }
});

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id || req.ip,
  message: { error: 'Too many uploads. Please try again later.' }
});

function validateCategory(req, res, next) {
  if (!UPLOAD_CATEGORIES.includes(req.params.category)) {
    return res.status(400).json({ error: 'Invalid category', validCategories: UPLOAD_CATEGORIES });
  }
  next();
}

// Validate stored files, record ownership, and build the response entries.
async function finaliseUploads(req, files) {
  const accepted = [];
  for (const file of files) {
    const isImage = file.mimetype.startsWith('image/');
    const tooBig = isImage && file.size > FILE_SIZE_LIMITS.image;
    if (tooBig || !matchesSignature(file.path, file.mimetype)) {
      files.forEach(f => removeQuietly(f.path));
      const err = new Error(tooBig ? 'Images may be at most 10MB' : 'File content does not match its type');
      err.status = 400;
      throw err;
    }
    accepted.push(file);
  }

  const baseUrl = process.env.API_BASE_URL || `http://localhost:${process.env.PORT || 3001}`;
  const { category } = req.params;
  const out = [];
  for (const file of accepted) {
    await pool.query(
      `INSERT INTO uploaded_files (user_id, tenant_id, category, filename, mime_type, size_bytes)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [req.user.id, req.user.tenant_id, category, file.filename, file.mimetype, file.size]
    );
    out.push({
      id: path.basename(file.filename, path.extname(file.filename)),
      filename: file.filename,
      mimeType: file.mimetype,
      size: file.size,
      category,
      url: `${baseUrl}/uploads/${category}/${file.filename}`,
      path: `/uploads/${category}/${file.filename}`
    });
  }
  return out;
}

/**
 * POST /api/uploads/:category
 */
router.post('/:category', authenticateToken, uploadLimiter, validateCategory, upload.array('files', 10), async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: 'No files uploaded' });
    }
    const uploadedFiles = await finaliseUploads(req, req.files);
    res.status(201).json({
      message: `${uploadedFiles.length} file(s) uploaded successfully`,
      files: uploadedFiles
    });
  } catch (error) {
    (req.files || []).forEach(f => error.status === 400 || removeQuietly(f.path));
    console.error('Upload error:', error.message);
    res.status(error.status || 500).json({ error: error.status === 400 ? error.message : 'Failed to upload files' });
  }
});

/**
 * POST /api/uploads/:category/single
 */
router.post('/:category/single', authenticateToken, uploadLimiter, validateCategory, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }
    const [file] = await finaliseUploads(req, [req.file]);
    res.status(201).json({ message: 'File uploaded successfully', file });
  } catch (error) {
    if (req.file && error.status !== 400) removeQuietly(req.file.path);
    console.error('Upload error:', error.message);
    res.status(error.status || 500).json({ error: error.status === 400 ? error.message : 'Failed to upload file' });
  }
});

/**
 * DELETE /api/uploads/:category/:filename
 * Only the uploader or an admin may delete a file.
 */
router.delete('/:category/:filename', authenticateToken, validateCategory, async (req, res) => {
  try {
    const { category } = req.params;
    const filename = path.basename(req.params.filename);
    const isAdmin = (req.user.roles || []).includes('Itiyum Admin');

    const result = await pool.query(
      `DELETE FROM uploaded_files
        WHERE category = $1 AND filename = $2 AND ($3::boolean OR user_id = $4)
        RETURNING id`,
      [category, filename, isAdmin, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'File not found' });
    }

    removeQuietly(path.join(UPLOAD_ROOT, category, filename));
    res.json({ message: 'File deleted successfully', filename });
  } catch (error) {
    console.error('Delete error:', error.message);
    res.status(500).json({ error: 'Failed to delete file' });
  }
});

/**
 * GET /api/uploads/list/:category  (admin only)
 */
router.get('/list/:category', authenticateToken, requireAdmin, validateCategory, async (req, res) => {
  try {
    const { category } = req.params;
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const baseUrl = process.env.API_BASE_URL || `http://localhost:${process.env.PORT || 3001}`;
    const result = await pool.query(
      `SELECT filename, mime_type, size_bytes, user_id, created_at FROM uploaded_files
        WHERE category = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [category, limit, offset]
    );
    res.json({
      category,
      count: result.rows.length,
      files: result.rows.map(r => ({
        filename: r.filename,
        size: Number(r.size_bytes),
        mimeType: r.mime_type,
        uploadedBy: r.user_id,
        createdAt: r.created_at,
        url: `${baseUrl}/uploads/${category}/${r.filename}`
      }))
    });
  } catch (error) {
    console.error('List error:', error.message);
    res.status(500).json({ error: 'Failed to list files' });
  }
});

// Error handling middleware for multer
router.use((error, req, res, next) => {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'File too large. Max size: 10MB for images, 100MB for videos' });
    }
    if (error.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ error: 'Too many files. Maximum 10 files per upload' });
    }
    return res.status(400).json({ error: 'Invalid upload' });
  }
  if (error) {
    return res.status(400).json({ error: /^Invalid file type/.test(error.message || '') ? error.message : 'Invalid upload' });
  }
  next();
});

module.exports = router;
