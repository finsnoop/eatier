/**
 * Shared JWT + auth-cookie helpers so every route issues tokens the same way.
 */
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

function generateAccessToken(payload, sessionTimeoutMinutes = null) {
  const expiresIn = sessionTimeoutMinutes
    ? `${sessionTimeoutMinutes}m`
    : (process.env.JWT_ACCESS_TOKEN_EXPIRES_IN || '1h');
  return jwt.sign({ ...payload, typ: 'access' }, process.env.JWT_SECRET, { expiresIn, algorithm: 'HS256' });
}

function refreshSigningKey() {
  const key = process.env.JWT_REFRESH_TOKEN_SECRET;
  if (key && key !== process.env.JWT_SECRET) return key;
  return crypto.createHmac('sha256', process.env.JWT_SECRET).update('itiyum:refresh:v1').digest();
}

function generateRefreshToken(payload) {
  return jwt.sign(
    { ...payload, typ: 'refresh' },
    refreshSigningKey(),
    { expiresIn: process.env.JWT_REFRESH_TOKEN_EXPIRES_IN || '7d', algorithm: 'HS256' }
  );
}

const COOKIE_BASE = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/'
};
// The refresh token is only needed by /api/auth/refresh, so it is not sent anywhere else.
const REFRESH_COOKIE = { ...COOKIE_BASE, path: '/api/auth' };

function setAuthCookies(res, accessToken, refreshToken, sessionTimeoutMinutes = 60) {
  res.cookie('access_token', accessToken, { ...COOKIE_BASE, maxAge: sessionTimeoutMinutes * 60 * 1000 });
  res.cookie('refresh_token', refreshToken, { ...REFRESH_COOKIE, maxAge: 7 * 24 * 60 * 60 * 1000 });
  // Remove any legacy refresh cookie that was scoped to '/'
  res.clearCookie('refresh_token', COOKIE_BASE);
}

function clearAuthCookies(res) {
  res.clearCookie('access_token', COOKIE_BASE);
  res.clearCookie('refresh_token', REFRESH_COOKIE);
  res.clearCookie('refresh_token', COOKIE_BASE);
}

/**
 * Tokens travel in httpOnly cookies only. Returning them in JSON as well would let any
 * injected script read and exfiltrate the session. RETURN_TOKEN_IN_BODY=true restores
 * the old behaviour for non-browser API clients.
 */
function tokenForBody(token) {
  return process.env.RETURN_TOKEN_IN_BODY === 'true' ? token : undefined;
}

module.exports = {
  tokenForBody,
  generateAccessToken,
  generateRefreshToken,
  refreshSigningKey,
  setAuthCookies,
  clearAuthCookies,
  COOKIE_BASE
};
