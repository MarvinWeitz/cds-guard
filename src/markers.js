'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { hashText, normaliseText, decode } = require('./hash')
const { listFiles, gitIgnored, toPosix } = require('./files')

// Works with any comment style: // # -- /* */ <!-- -->. An id ends with a letter, digit or "_",
// so the "--" of a closing "-->" is never part of it.
const MARKER = /@protected-(begin|end)(?!-?[A-Za-z0-9_])(?:\s+([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9_])?))?/g
// Documentation shows markers without meaning them. "markerFiles" can still name such a file.
const DOCS = /\.(md|markdown|adoc|rst|txt)$/i

/** Whether a line with a marker has more on it than the marker and the comment signs around it. */
function hasCode (line) {
  return /[^\s/*#<>!;%"'-]/.test(line.replace(MARKER, ''))
}

/** What a block protects: the lines between its markers, and a marker's own line when it has code on it. */
function blockBody (lines, start, end) {
  const own = i => hasCode(lines[i]) ? [lines[i]] : []
  return (start === end ? own(start) : [...own(start), ...lines.slice(start + 1, end), ...own(end)]).join('\n')
}

/** Parse all marker blocks in one file. Returns { blocks: [{id, body, line}], errors: [{id, line, message}] }. */
function parseMarkers (text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  const errors = []
  let open = null
  lines.forEach((text, i) => {
    const line = i + 1
    for (const [, kind, id] of text.matchAll(MARKER)) {
      if (kind === 'begin') {
        if (!id) { errors.push({ id: '?', line, message: '@protected-begin without an id' }); continue }
        if (open) errors.push({ id: open.id, line, message: `nested @protected-begin "${id}" inside "${open.id}"` })
        open = { id, start: i }
      } else {
        if (!open) { errors.push({ id: id || '?', line, message: '@protected-end without @protected-begin' }); continue }
        if (id && id !== open.id) errors.push({ id: open.id, line, message: `@protected-end "${id}" closes "${open.id}"` })
        blocks.push({ id: open.id, line: open.start + 1, body: blockBody(lines, open.start, i) })
        open = null
      }
    }
  })
  if (open) errors.push({ id: open.id, line: open.start + 1, message: `@protected-begin "${open.id}" is never closed` })
  return { blocks, errors }
}

const scanCache = new Map()
/** Marker blocks in the given files, or in every text file except documentation. */
function scan (root, patterns, ignore) {
  const cacheKey = JSON.stringify([root, patterns, ignore])
  if (scanCache.has(cacheKey)) return scanCache.get(cacheKey)
  const files = patterns.length ? listFiles(root, patterns, ignore) : listFiles(root, ['**/*'], ignore).filter(f => !DOCS.test(f))
  const found = []
  for (const f of files) {
    const data = fs.readFileSync(path.join(root, f))
    const content = data.includes('@protected-') && decode(data)
    if (content) found.push({ file: toPosix(f), encoding: content.encoding, ...parseMarkers(content.text) })
  }
  const ignored = gitIgnored(root, found.map(x => x.file))
  const result = found.filter(x => !ignored.has(x.file))
  scanCache.set(cacheKey, result)
  return result
}

function collectMarkers (rule, root, config) {
  const items = {}
  if (!rule.markers.length) return items
  const scanned = scan(root, rule.markerFiles, config.ignore)
  for (const id of rule.markers) {
    let found = 0
    for (const { file, encoding, blocks, errors } of scanned) {
      for (const err of errors.filter(x => x.id === id)) items[`marker:${id}@${file}:${err.line}`] = { missing: err.message, file, line: err.line }
      const mine = blocks.filter(b => b.id === id)
      mine.forEach((b, n) => {
        found++
        const key = mine.length > 1 ? `marker:${id}@${file}#${n + 1}` : `marker:${id}@${file}`
        items[key] = { hash: hashText(b.body, encoding), value: normaliseText(b.body), file, line: b.line }
      })
    }
    if (!found && !Object.keys(items).some(k => k.startsWith(`marker:${id}@`))) items[`marker:${id}`] = { missing: 'no @protected-begin block with this id found' }
  }
  return items
}

/** Markers no rule names, so nothing protects them: [{file, line, message}]. */
function unusedMarkers (root, config) {
  const used = new Set(config.rules.flatMap(r => r.markers))
  return scan(root, [], config.ignore).flatMap(({ file, blocks, errors }) => [
    ...blocks.filter(b => !used.has(b.id)).map(b => ({ file, line: b.line, message: `no rule protects the marker block "${b.id}"` })),
    ...errors.filter(e => !used.has(e.id)).map(({ line, message }) => ({ file, line, message }))
  ])
}

function resetCache () { scanCache.clear() }

module.exports = { collectMarkers, unusedMarkers, parseMarkers, resetCache }
