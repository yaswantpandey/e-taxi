'use strict';
const multer = require('multer');
const { AppError } = require('../lib/response');
const { ALLOWED_MIME } = require('../lib/fileSniff');

// Memory storage: the file is fully validated (size, declared type, magic bytes) before anything
// touches disk. Single file, no extra fields, bounded header sizes.
function singleUpload(field, maxBytes) {
  const mw = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes, files: 1, fields: 0, parts: 2, headerPairs: 50 },
    fileFilter: (req, file, cb) =>
      ALLOWED_MIME.includes(file.mimetype)
        ? cb(null, true)
        : cb(new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Only JPEG, PNG or PDF files are allowed')),
  }).single(field);

  return (req, res, next) =>
    mw(req, res, (err) => {
      if (!err) return req.file ? next() : next(new AppError(400, 'FILE_REQUIRED', `Upload a file in field "${field}"`));
      if (err instanceof AppError) return next(err);
      if (err.code === 'LIMIT_FILE_SIZE') return next(new AppError(413, 'FILE_TOO_LARGE', `File must be under ${Math.floor(maxBytes / 1048576)} MB`));
      return next(new AppError(400, 'UPLOAD_INVALID', 'Invalid upload'));
    });
}

module.exports = { singleUpload };
