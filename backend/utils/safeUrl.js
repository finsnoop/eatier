/**
 * Outbound-URL guard against server-side request forgery (SSRF).
 *
 * A user-supplied URL (webhooks, integrations) must only ever reach the public
 * internet: never localhost, the Docker network (postgres, backend), private
 * ranges, or cloud metadata endpoints such as 169.254.169.254.
 */
const dns = require('dns').promises;
const net = require('net');
const ipaddr = require('ipaddr.js');

const BLOCKED_HOSTNAMES = /^(localhost|.*\.localhost|.*\.local|.*\.internal|postgres|backend|frontend|metadata\.google\.internal)$/i;

function isPublicAddress(address) {
  try {
    let parsed = ipaddr.parse(address);
    if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) parsed = parsed.toIPv4Address();
    return parsed.range() === 'unicast';
  } catch (_) {
    return false;
  }
}

/**
 * Validate a URL for outbound use. Resolves DNS and rejects any non-public address.
 * Returns { url, address } where `address` is the vetted IP to connect to (pinning it
 * prevents DNS rebinding between the check and the request).
 */
async function assertPublicHttpsUrl(raw, { allowHttp = false } = {}) {
  let url;
  try {
    url = new URL(String(raw));
  } catch (_) {
    throw new Error('Invalid URL');
  }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new Error('Webhook URLs must use https');
  }
  if (url.username || url.password) throw new Error('URLs with credentials are not allowed');
  if (url.port && !['443', '8443', ...(allowHttp ? ['80', '8080'] : [])].includes(url.port)) {
    throw new Error('Only standard web ports are allowed');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (BLOCKED_HOSTNAMES.test(host)) throw new Error('This address is not allowed');

  let address;
  if (net.isIP(host)) {
    address = host;
  } else {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (!records.length) throw new Error('Host could not be resolved');
    if (!records.every(r => isPublicAddress(r.address))) throw new Error('This address is not allowed');
    address = records[0].address;
  }
  if (!isPublicAddress(address)) throw new Error('This address is not allowed');
  return { url, address };
}

module.exports = { assertPublicHttpsUrl, isPublicAddress };
