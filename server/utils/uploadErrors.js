const multer = require("multer");
const ApiError = require("./ApiError");

/**
 * Errors from parsing a multipart upload are the client's fault, not the
 * server's: answer 400 (413 for a file over the limit) instead of letting them
 * reach the error handler as an unexpected 500 (logged + sent to Sentry).
 * Anything else — e.g. a disk error writing the temp file — stays a 500.
 */
const PARSE_ERRORS = /^(Unexpected end of (form|file)|Malformed part header|Multipart: Boundary not found|Unsupported content type|Missing Content-Type|Request (aborted|closed))/;

function toUploadError(err) {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") return new ApiError(413, "File too large (max 100 MB)");
    return ApiError.badRequest(`Invalid upload: ${err.message}`);
  }
  if (err && PARSE_ERRORS.test(err.message || "")) return ApiError.badRequest("Malformed upload request");
  return err;
}

/** upload.single(field) with parse errors mapped to 400/413. */
function singleFile(upload, field) {
  const handler = upload.single(field);
  return (req, res, next) => handler(req, res, (err) => next(err ? toUploadError(err) : undefined));
}

module.exports = { toUploadError, singleFile };
