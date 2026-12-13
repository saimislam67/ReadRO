function sanitizeDiagnostic(value) {
  return String(value || "Unknown non-Error rejection")
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[REDACTED DATABASE URL]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+/gi, "[REDACTED SUPABASE KEY]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]{10,})?\b/g, "[REDACTED TOKEN]")
    .replace(/\b(password|passphrase|secret|token|api[_-]?key|service[_-]?role[_-]?key|authorization|connection[_-]?string|database[_-]?url)(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1$2[REDACTED]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 500);
}

function toSafeError(reason, context = "Operation") {
  const source = reason && typeof reason === "object" ? reason : {};
  const reasonMessage = source.message || (reason && typeof reason === "object" ? "Non-Error rejection" : reason);
  const message = sanitizeDiagnostic(reasonMessage);
  const safeCode = sanitizeDiagnostic(source.code || "");
  const code = /^[A-Za-z0-9_.-]{1,64}$/.test(safeCode)
    ? safeCode
    : undefined;
  const statusValue = Number(source.status || source.statusCode);
  const status = Number.isInteger(statusValue) && statusValue >= 400 && statusValue <= 599
    ? statusValue
    : undefined;
  const error = new Error(`${context} failed${code ? ` (${code})` : ""}: ${message}`);
  error.name = "ReadRoError";
  if (code) error.code = code;
  if (status) error.status = status;
  return error;
}

function logSafeError(logger, event, reason, context = event) {
  const error = reason instanceof Error && reason.name === "ReadRoError"
    ? reason
    : toSafeError(reason, context);
  const diagnostic = {
    name: error.name,
    code: error.code,
    status: error.status,
    message: sanitizeDiagnostic(error.message)
  };
  try {
    logger.error(`[ReadRo] ${event}`, diagnostic);
  } catch {
    process.emitWarning("ReadRo could not write a safe diagnostic log; the original error details were omitted.");
  }
}

function asyncHandler(handler) {
  return function expressAsyncHandler(req, res, next) {
    return Promise.resolve()
      .then(() => handler(req, res, next))
      .catch(next);
  };
}

module.exports = { sanitizeDiagnostic, toSafeError, logSafeError, asyncHandler };
