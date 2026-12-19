/**
 * Validation for advertiser-supplied ad content. Ads are shown to every visitor,
 * so links must be http(s) and media must be real URLs (uploaded files or https),
 * never inline base64 blobs or javascript: URLs.
 */
const MAX_MEDIA = 10;

function isHttpUrl(value) {
  try {
    return ['http:', 'https:'].includes(new URL(String(value)).protocol);
  } catch (_) {
    return false;
  }
}

// Uploaded file paths (/uploads/...) or absolute http(s) URLs
function isMediaUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  if (/^\/(api\/)?uploads\/[a-z]+\/[A-Za-z0-9._-]+$/.test(value)) return true;
  return isHttpUrl(value);
}

/**
 * Returns an error message, or null when the body is acceptable.
 * Only checks fields that are present.
 */
function validateAdContent(body = {}) {
  const textLimits = {
    title: 200, description: 2000, headline: 200, bodyText: 2000,
    callToAction: 50, ctaText: 50, ctaType: 50, ctaPhone: 40
  };
  for (const [field, max] of Object.entries(textLimits)) {
    const v = body[field];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string' || v.length > max) return `${field} must be text of at most ${max} characters`;
  }
  for (const field of ['ctaUrl', 'destinationUrl']) {
    const v = body[field];
    if (v === undefined || v === null || v === '') continue;
    if (!isHttpUrl(v) || String(v).length > 2048) return 'Links must start with http:// or https://';
  }
  for (const field of ['imageUrl', 'videoUrl']) {
    const v = body[field];
    if (v === undefined || v === null || v === '') continue;
    if (!isMediaUrl(v)) return 'Upload media files first; inline (base64) images are not accepted';
  }
  for (const field of ['mediaUrls', 'videoUrls']) {
    const v = body[field];
    if (v === undefined || v === null) continue;
    if (!Array.isArray(v) || v.length > MAX_MEDIA || !v.every(isMediaUrl)) {
      return `${field} must be a list of up to ${MAX_MEDIA} uploaded media URLs`;
    }
  }
  return null;
}

module.exports = { validateAdContent, isHttpUrl, isMediaUrl };
