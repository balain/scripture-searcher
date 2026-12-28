// Counts wrong keys per client in fixed windows. A client that reaches the limit gets 429
// until its window ends, even with the right key, so the responses can't reveal a guess.
// Right keys never add to the count, and they don't clear it either: behind a proxy without
// TRUST_PROXY every client shares one address, and a reader's saves would otherwise reset it.
function createFailureLimit({ limit, windowMs, now }) {
  const failures = new Map();
  return {
    retryAfter(client) {
      const entry = failures.get(client);
      if (!entry) return 0;
      const remaining = entry.resetAt - now();
      if (remaining <= 0) {
        failures.delete(client);
        return 0;
      }
      return entry.count >= limit ? Math.ceil(remaining / 1000) : 0;
    },
    fail(client) {
      const time = now();
      if (failures.size >= 10000) {
        for (const [key, { resetAt }] of failures) if (resetAt <= time) failures.delete(key);
      }
      const entry = failures.get(client);
      if (entry && entry.resetAt > time) entry.count += 1;
      else failures.set(client, { count: 1, resetAt: time + windowMs });
    },
  };
}

function clientAddress(req, trustProxy) {
  if (trustProxy) {
    // The proxy appends the address it saw, so the last entry is the one a client can't forge.
    const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').map((part) => part.trim()).filter(Boolean);
    if (forwarded.length) return forwarded.at(-1);
  }
  return req.socket.remoteAddress ?? '';
}

module.exports = { createFailureLimit, clientAddress };
