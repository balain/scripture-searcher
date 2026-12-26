const test = require('node:test');
const assert = require('node:assert/strict');
const { vpnConfig, createAccess } = require('./translation-access');

const local = 'a'.repeat(32);
const env = {
  TRANSLATION_VPN_ORIGIN: 'https://reader.example.ts.net:8443',
  TRANSLATION_VPN_KEY: 'b'.repeat(32),
  TRANSLATION_VPN_USERS: 'first@example.org, second@example.org',
  TRANSLATION_ADMIN_KEY: local,
};
const vpn = vpnConfig(env);
const request = (headers = {}) => ({ method: 'POST', headers: {
  origin: vpn.origin, 'tailscale-user-login': 'first@example.org', authorization: 'Bearer ' + vpn.key, ...headers,
} });

test('VPN administration is opt-in and requires a precise origin, logins and distinct secret', () => {
  assert.equal(vpnConfig({}), null);
  for (const overrides of [
    { TRANSLATION_VPN_ORIGIN: 'http://reader.example.ts.net' },
    { TRANSLATION_VPN_ORIGIN: 'https://reader.example.ts.net/path' },
    { TRANSLATION_VPN_USERS: ' ' }, { TRANSLATION_VPN_KEY: local }, { TRANSLATION_VPN_PORT: '3000' },
  ]) assert.throws(() => vpnConfig({ ...env, ...overrides }));
});

test('VPN and local requests require their own key and origin', () => {
  const access = createAccess(local, vpn);
  const direct = { method: 'POST', headers: { host: 'localhost:3000', origin: 'http://localhost:3000',
    authorization: 'Bearer ' + local } };
  assert.equal(access(direct, false), 200);
  assert.equal(access(direct, true), 403);
  assert.equal(access(request(), true), 200);
  assert.equal(access(request(), false), 403);
  assert.equal(access(request({ authorization: 'Bearer ' + local }), true), 401);
  assert.equal(access(request({ origin: 'https://other.example.ts.net' }), true), 403);
  assert.equal(access(request({ 'tailscale-user-login': undefined }), true), 403);
  assert.equal(access(request({ 'tailscale-user-login': 'other@example.org' }), true), 403);
  direct.headers['x-forwarded-for'] = '127.0.0.1';
  assert.equal(access(direct, false), 403);
});

test('failed key attempts are isolated by Tailscale login and expire', () => {
  let now = 0;
  const access = createAccess(local, vpn, () => now);
  for (let i = 0; i < 10; i++) assert.equal(access(request({ authorization: 'wrong' }), true), 401);
  assert.deepEqual(access(request(), true), { retryAfter: 600 });
  assert.equal(access(request({ 'tailscale-user-login': 'second@example.org' }), true), 200);
  now += 600000;
  assert.equal(access(request(), true), 200);
});
