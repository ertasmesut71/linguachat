/**
 * Proxy check (production only): what does req.ip, the rate limiters' key, come from?
 *
 * Live traffic goes Cloudflare → Render → this app. `trust proxy` = 1 makes req.ip
 * the right-most X-Forwarded-For entry. This logs, for the first few forwarded
 * requests after start, only the structure — never an IP address:
 * how many X-Forwarded-For entries arrive, which one req.ip is, whether it equals
 * Cloudflare's CF-Connecting-IP (the real client), whether it is a private address,
 * and which instance answered. Read the "[proxy-check]" lines in the Render logs.
 */
const os = require("os");

const MAX_LOGS = 5;
let logged = 0;

const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|127\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i;
const norm = (ip) => String(ip || "").trim().replace(/^::ffff:/i, "");

// Position counted from the right (1 = last entry), or null when not in the list.
const fromRight = (list, ip) => (ip && list.lastIndexOf(ip) !== -1 ? list.length - list.lastIndexOf(ip) : null);

function describeClientIp(req) {
  const xff = String(req.headers["x-forwarded-for"] || "").split(",").map(norm).filter(Boolean);
  const ip = norm(req.ip);
  const cf = norm(req.headers["cf-connecting-ip"]);
  return {
    trustProxy: req.app?.get?.("trust proxy") ?? null,
    xffEntries: xff.length,
    reqIpXffPositionFromRight: fromRight(xff, ip),
    cfConnectingIpPresent: Boolean(cf),
    reqIpEqualsCfConnectingIp: Boolean(cf) && cf === ip,
    cfConnectingIpXffPositionFromRight: fromRight(xff, cf),
    trueClientIpPresent: Boolean(req.headers["true-client-ip"]),
    reqIpIsPrivate: PRIVATE.test(ip),
    instance: os.hostname(),
  };
}

function proxyCheck(req, res, next) {
  if (logged < MAX_LOGS && req.headers["x-forwarded-for"]) {
    logged++;
    console.log("[proxy-check]", JSON.stringify(describeClientIp(req)));
  }
  next();
}

module.exports = { proxyCheck, describeClientIp };
