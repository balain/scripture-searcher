const { createHash, timingSafeEqual } = require('node:crypto');
const { createFailureLimit } = require('./access-limit');

const digest = (text) => createHash('sha256').update(text).digest();

function vpnConfig(env) {
  const { TRANSLATION_VPN_ORIGIN: origin, TRANSLATION_VPN_KEY: key,
    TRANSLATION_VPN_USERS: users, TRANSLATION_VPN_PORT: port = '3100' } = env;
  if (!origin && !key && !users) return null;
  const url = URL.parse(origin);
  if (!url || url.protocol !== 'https:' || url.origin !== origin || !url.hostname.endsWith('.ts.net')) {
    throw Error('Set TRANSLATION_VPN_ORIGIN to the exact HTTPS ts.net origin without a trailing slash.');
  }
  const logins = new Set(users?.split(',').map((name) => name.trim()).filter(Boolean));
  if (!logins.size) throw Error('Set TRANSLATION_VPN_USERS to the allowed Tailscale logins.');
  if (!key || !/^[!-~]{32,}$/.test(key) || [env.TRANSLATION_ADMIN_KEY, env.SESSION_NOTES_KEY].includes(key)) {
    throw Error('Use a separate TRANSLATION_VPN_KEY with at least 32 printable non-space ASCII characters.');
  }
  if (!/^\d+$/.test(port) || +port < 1 || +port > 65535 || +port === Number(env.PORT || 3000)) {
    throw Error('Choose a distinct TRANSLATION_VPN_PORT between 1 and 65535.');
  }
  return { origin, logins, key, port: Number(port) };
}

function createAccess(localKey, vpn, now = Date.now) {
  const failures = createFailureLimit({ limit: 10, windowMs: 600000, now });
  return (req, remote) => {
    const { headers, method } = req;
    const login = headers['tailscale-user-login'];
    const key = remote ? vpn?.key : localKey;
    if (!key || method !== 'POST') return 403;
    if (remote) {
      if (headers.origin !== vpn.origin || !vpn.logins.has(login)) return 403;
    } else if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(headers.host) ||
        headers.origin !== 'http://' + headers.host ||
        Object.keys(headers).some((name) => /^(forwarded|x-forwarded-|x-real-ip|tailscale-)/.test(name))) {
      return 403;
    }
    const client = remote ? 'vpn:' + login : 'local';
    const delay = failures.retryAfter(client);
    if (delay) return { retryAfter: delay };
    if (!timingSafeEqual(digest(headers.authorization ?? ''), digest('Bearer ' + key))) {
      failures.fail(client);
      return 401;
    }
    return 200;
  };
}

module.exports = { vpnConfig, createAccess };
