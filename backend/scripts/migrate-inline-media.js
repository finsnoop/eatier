#!/usr/bin/env node
/**
 * One-off: move legacy base64 images stored inside database rows into real upload
 * files, and replace them with the file URL.
 *
 * Why: the API now rejects inline base64 media in JSON. Rows created before that
 * still hold data: URLs; when such a record is edited, the client would send the
 * blob back and be rejected. This script converts them once.
 *
 * Safe to run repeatedly. Use --dry-run to report only.
 *   node scripts/migrate-inline-media.js [--dry-run]
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pool = require('../config/database');

const DRY = process.argv.includes('--dry-run');
const UPLOAD_ROOT = path.join(__dirname, '..', 'uploads');
const BASE = (process.env.API_BASE_URL || '').replace(/\/+$/, '');
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' };

// table, column, kind (text | array | jsonb), upload category
const TARGETS = [
  ['ad_campaigns', 'image_url', 'text', 'ads'],
  ['ad_campaigns', 'media_urls', 'array', 'ads'],
  ['business_photos', 'photo_url', 'text', 'businesses'],
  ['businesses', 'background_image', 'text', 'businesses'],
  ['businesses', 'cover_image_url', 'text', 'businesses'],
  ['businesses', 'logo_url', 'text', 'businesses'],
  ['businesses', 'profile_photos', 'jsonb', 'businesses'],
  ['community_posts', 'image_urls', 'array', 'posts'],
  ['community_posts', 'images', 'jsonb', 'posts'],
  ['menus', 'background_image', 'text', 'menus'],
  ['menu_items', 'image_url', 'text', 'menus'],
  ['reviews', 'images', 'jsonb', 'posts'],
  ['user_posts', 'image_urls', 'jsonb', 'posts'],
  ['users', 'profile_photo', 'text', 'profiles'],
  ['users', 'background_photo', 'text', 'profiles'],
  ['users', 'portfolio_images', 'jsonb', 'profiles']
];

let converted = 0;

function saveDataUrl(value, category) {
  const m = /^data:([\w.+-]+\/[\w.+-]+);base64,(.*)$/s.exec(value);
  if (!m || !EXT[m[1]]) return null; // unknown type: leave untouched
  const filename = `${crypto.randomUUID()}.${EXT[m[1]]}`;
  if (!DRY) {
    fs.mkdirSync(path.join(UPLOAD_ROOT, category), { recursive: true });
    fs.writeFileSync(path.join(UPLOAD_ROOT, category, filename), Buffer.from(m[2], 'base64'));
  }
  converted++;
  return `${BASE || '/api'}/uploads/${category}/${filename}`;
}

function convert(value, category) {
  if (typeof value === 'string') return value.startsWith('data:') ? (saveDataUrl(value, category) || value) : value;
  if (Array.isArray(value)) return value.map(v => convert(v, category));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, convert(v, category)]));
  }
  return value;
}

(async () => {
  try {
    for (const [table, column, kind, category] of TARGETS) {
      const exists = await pool.query(
        'SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2', [table, column]);
      if (!exists.rows.length) continue;
      const filter = kind === 'text' ? `${column} LIKE 'data:%'` : `${column}::text LIKE '%data:%'`;
      const { rows } = await pool.query(`SELECT id, ${column} AS v FROM ${table} WHERE ${filter}`);
      for (const row of rows) {
        const before = converted;
        const next = convert(row.v, category);
        if (converted === before) continue;
        if (!DRY) {
          await pool.query(`UPDATE ${table} SET ${column} = $1 WHERE id = $2`,
            [kind === 'jsonb' ? JSON.stringify(next) : next, row.id]);
        }
      }
      if (rows.length) console.log(`${table}.${column}: ${rows.length} row(s) with inline media`);
    }
    console.log(`${DRY ? '[dry run] would convert' : 'Converted'} ${converted} inline media item(s)`);
  } catch (err) {
    console.error('Failed:', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
