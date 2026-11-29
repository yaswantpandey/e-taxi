'use strict';

// Detects real file type from magic bytes. The client-sent Content-Type and filename are never trusted.
const SIGNATURES = [
  { mime: 'image/jpeg', ext: 'jpg', bytes: [0xff, 0xd8, 0xff] },
  { mime: 'image/png', ext: 'png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: 'application/pdf', ext: 'pdf', bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] }, // %PDF-
];

function sniff(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  for (const s of SIGNATURES) {
    if (buffer.length >= s.bytes.length && s.bytes.every((b, i) => buffer[i] === b)) return { mime: s.mime, ext: s.ext };
  }
  return null;
}

// Rejects polyglots that hide active content inside an otherwise valid image/PDF header.
function containsActiveContent(buffer, mime) {
  const head = buffer.subarray(0, Math.min(buffer.length, 1024 * 1024)).toString('latin1').toLowerCase();
  if (mime !== 'application/pdf' && /<script|<html|<svg|<\?php/.test(head)) return true;
  if (mime === 'application/pdf' && /\/javascript|\/js\s|\/launch|\/embeddedfile/.test(head)) return true;
  return false;
}

module.exports = { sniff, containsActiveContent, ALLOWED_MIME: SIGNATURES.map((s) => s.mime) };
