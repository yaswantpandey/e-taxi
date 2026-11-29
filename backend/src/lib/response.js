'use strict';

class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = true;
  }
}

const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });

module.exports = { AppError, ok };
