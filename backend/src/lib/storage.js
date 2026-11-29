'use strict';
const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const KEY_RE = /^[0-9a-f-]{36}\.(jpg|png|pdf)$/;

// Local private storage (dev). Lives outside any static/web root; nothing here is ever served directly.
// Same interface can be implemented over S3-compatible storage (put/stream/remove).
function createLocalStorage(baseDir) {
  const root = path.resolve(baseDir);
  fsSync.mkdirSync(root, { recursive: true, mode: 0o700 });

  function resolveKey(key) {
    if (!KEY_RE.test(key)) throw new Error('invalid storage key');
    const p = path.resolve(root, key);
    if (path.dirname(p) !== root) throw new Error('path traversal blocked');
    return p;
  }

  return {
    newKey: (ext) => `${randomUUID()}.${ext}`,
    async put(key, buffer) {
      await fs.writeFile(resolveKey(key), buffer, { flag: 'wx', mode: 0o600 }); // wx: never overwrite
    },
    stream: (key) => fsSync.createReadStream(resolveKey(key)),
    async exists(key) {
      try {
        await fs.access(resolveKey(key));
        return true;
      } catch {
        return false;
      }
    },
    async remove(key) {
      await fs.rm(resolveKey(key), { force: true });
    },
  };
}

module.exports = { createLocalStorage };
