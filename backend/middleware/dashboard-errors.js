// Keep error codes stable across dashboard endpoints. Never forward database
// diagnostics or stack traces from a failed operation to the browser.
const codes = {
  400: 'INVALID_REQUEST', 401: 'SIGN_IN_REQUIRED', 403: 'ACCESS_DENIED',
  404: 'NOT_FOUND', 409: 'CONFLICT', 413: 'PAYLOAD_TOO_LARGE',
  422: 'VALIDATION_FAILED', 429: 'RATE_LIMITED'
};

module.exports = function dashboardErrors(req, res, next) {
  const json = res.json;
  res.json = function (body) {
    const status = this.statusCode;
    if (status >= 400) {
      this.set('Cache-Control', 'private, no-store');
      if (status >= 500) {
        body = { error: 'The service is temporarily unavailable.', code: 'SERVICE_UNAVAILABLE' };
      } else if (body && typeof body === 'object' && !Array.isArray(body)) {
        const { stack, ...safe } = body;
        body = { ...safe, code: safe.code || codes[status] || 'REQUEST_FAILED' };
      }
    }
    return json.call(this, body);
  };
  next();
};
