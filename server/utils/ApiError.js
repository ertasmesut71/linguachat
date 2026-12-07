/**
 * Operational error that gets caught by the global error handler
 * and returned as a structured JSON response.
 *
 * Every error response carries a stable `code` the client turns into text in
 * the user's interface language (client/src/i18n). Without an explicit code the
 * handler sends a generic one for the status (see DEFAULT_CODES). The English
 * `message` stays for logs and as the client's fallback.
 */
const DEFAULT_CODES = {
  400: "BAD_REQUEST", 401: "UNAUTHORIZED", 403: "FORBIDDEN", 404: "NOT_FOUND",
  409: "CONFLICT", 422: "UNPROCESSABLE", 429: "RATE_LIMITED", 500: "INTERNAL", 503: "UNAVAILABLE",
};

class ApiError extends Error {
  constructor(statusCode, message, details = null) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.details = details;
    this.code = null;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }

  /** Attach a stable error code, e.g. ApiError.unauthorized("Invalid credentials").withCode("INVALID_CREDENTIALS"). */
  withCode(code) {
    this.code = code;
    return this;
  }

  static badRequest(message, details) {
    return new ApiError(400, message, details);
  }

  static unauthorized(message = "Authentication required") {
    return new ApiError(401, message);
  }

  static forbidden(message = "Insufficient permissions") {
    return new ApiError(403, message);
  }

  static notFound(resource = "Resource") {
    return new ApiError(404, `${resource} not found`);
  }

  static conflict(message) {
    return new ApiError(409, message);
  }

  static internal(message = "Internal server error") {
    return new ApiError(500, message);
  }

  static unavailable(message = "Service temporarily unavailable") {
    return new ApiError(503, message);
  }
}

ApiError.DEFAULT_CODES = DEFAULT_CODES;

module.exports = ApiError;
