/**
 * How many proxies in front of the app Express trusts, so req.ip (and with it
 * every rate limit) is the real client.
 *
 * Render: Cloudflare → Render → app. Cloudflare appends the client IP to
 * X-Forwarded-For, Render appends the Cloudflare edge IP, so the client is the
 * 2nd entry from the right (seen in the Render logs, 8 Dec 2026). The edge IP
 * changes from request to request, so with 1 the limits did not hold per user.
 * Entries further left come from the client and can be faked; with 2 Express
 * never reads them. Render sets RENDER=true on its services.
 *
 * Docker Compose (nginx → app): one proxy.
 */
function trustProxyHops(env = process.env) {
  return env.RENDER ? 2 : 1;
}

module.exports = { trustProxyHops };
