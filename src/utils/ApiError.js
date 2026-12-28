class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
  static badRequest(code, message, details) { return new ApiError(400, code, message, details); }
  static unauthorized(code, message) { return new ApiError(401, code, message || 'Unauthorized'); }
  static forbidden(code, message) { return new ApiError(403, code, message || 'Forbidden'); }
  static notFound(code, message) { return new ApiError(404, code, message || 'Not found'); }
  static conflict(code, message, details) { return new ApiError(409, code, message, details); }
}

module.exports = ApiError;
