'use strict'
const crypto = require('node:crypto')
const { isUtf8 } = require('node:buffer')

/** Deterministic JSON: sorted object keys, everything else as it is. */
function canonical (value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object' && !JSON.isRawJSON(value)) {
    // fromEntries keeps a key called "__proto__"; an assignment would lose it.
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  }
  return value
}

function sha256 (data) {
  return 'sha256:' + crypto.createHash('sha256').update(data).digest('hex')
}

function hashJson (value) {
  return sha256(JSON.stringify(canonical(value)))
}

/** Readable form of what hashJson hashes, for showing differences. Never hashed. */
function prettyJson (value) {
  return JSON.stringify(canonical(value), null, 2)
}

/** Normalise line endings and trailing whitespace so formatting noise does not count. */
function normaliseText (text) {
  return text.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, '')).join('\n').replace(/\n+$/, '')
}

function hashText (text, encoding = 'utf8') {
  return sha256(Buffer.from(normaliseText(text), encoding))
}

/**
 * The text of a file and its encoding, or null for a binary file (one with a NUL byte, as in Git).
 * Text that is not UTF-8 is read as Latin-1, where every byte stays a different character.
 */
function decode (buffer) {
  if (buffer.includes(0)) return null
  const encoding = isUtf8(buffer) ? 'utf8' : 'latin1'
  return { text: buffer.toString(encoding), encoding }
}

module.exports = { canonical, hashJson, prettyJson, hashText, normaliseText, decode, sha256 }
