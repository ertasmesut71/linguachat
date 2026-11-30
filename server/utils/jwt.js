const jwt = require("jsonwebtoken");
const config = require("../config");

// Session version claim (users.token_version); see utils/sessions.js
const tv = (payload) => (Number.isInteger(payload.tokenVersion) ? payload.tokenVersion : 0);

/**
 * Sign an access token embedding the user id, role and session version.
 * @param {{ id: string, role: string, tokenVersion?: number }} payload
 * @returns {string}
 */
function signAccessToken(payload) {
  return jwt.sign(
    { sub: payload.id, role: payload.role, tv: tv(payload) },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn }
  );
}

/**
 * Sign a refresh token (longer lived, minimal claims).
 * @param {{ id: string, tokenVersion?: number }} payload
 * @returns {string}
 */
function signRefreshToken(payload) {
  return jwt.sign(
    { sub: payload.id, type: "refresh", tv: tv(payload) },
    config.jwt.secret,
    { expiresIn: config.jwt.refreshExpiresIn }
  );
}

/**
 * Verify and decode a token.
 * @param {string} token
 * @returns {object} decoded payload
 * @throws {jwt.JsonWebTokenError | jwt.TokenExpiredError}
 */
function verifyToken(token) {
  return jwt.verify(token, config.jwt.secret);
}

module.exports = {
  signAccessToken,
  signRefreshToken,
  verifyToken,
};
