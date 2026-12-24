'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const fg = require('fast-glob')
const { hashText, hashJson, normaliseText, prettyJson, decode, sha256 } = require('./hash')

// Never searched: Git's own files, and the guard's, which the guard owners approve.
const NEVER = ['**/.git/**', '.guard/**']
// Installed and generated code. Searched only by a pattern that names the folder.
const SKIPPED_FOLDERS = ['node_modules', 'gen', 'dist']

function toPosix (p) { return p.split(path.sep).join('/') }

function isFile (abs) {
  try { return fs.statSync(abs).isFile() } catch { return false }
}

function isFolder (abs) {
  try { return fs.statSync(abs).isDirectory() } catch { return false }
}

/** Files that match one pattern. Links to files count; links to folders are not followed, as they can loop. */
function glob (root, pattern, ignore) {
  return fg.sync(pattern, { cwd: root, dot: true, onlyFiles: false, followSymbolicLinks: false, objectMode: true, ignore })
    .filter(e => e.dirent.isFile() || (e.dirent.isSymbolicLink() && isFile(path.join(root, e.path))))
    .map(e => e.path)
}

function ignoreFor (pattern, ignore) {
  const named = pattern.split(/[/{},]/)
  return [...NEVER, ...SKIPPED_FOLDERS.filter(d => !named.includes(d)).map(d => `**/${d}/**`), ...ignore]
}

/**
 * The files Git ignores. They never reach a pull request, so locking them would only fail there.
 * Git leaves out tracked files. Without Git or outside a repository, nothing counts as ignored.
 */
function gitIgnored (root, files) {
  if (!files.length) return new Set()
  const r = spawnSync('git', ['check-ignore', '-z', '--stdin'], { cwd: root, input: files.join('\0'), encoding: 'utf8', maxBuffer: 2 ** 30, windowsHide: true })
  return new Set(r.status === 0 ? r.stdout.split('\0') : [])
}

/** Files that match any of the patterns and none of those that start with "!". */
function listFiles (root, patterns, ignore) {
  const isNegative = p => /^!(?!\()/.test(p)
  const without = patterns.filter(isNegative).map(p => p.slice(1))
  return [...new Set(patterns.filter(p => !isNegative(p)).flatMap(p => glob(root, p, [...ignoreFor(p, ignore), ...without])))].sort()
}

function whyNoFile (root, pattern, ignore) {
  if (isFolder(path.join(root, pattern))) return `this is a folder; use "${pattern.replace(/\/+$/, '')}/**" for the files in it`
  const all = glob(root, pattern, ['**/.git/**'])
  if (!all.length) return 'no file matches this pattern'
  if (all.every(f => f.startsWith('.guard/'))) return 'a rule cannot protect files in .guard/; the guard owners approve them'
  if (glob(root, pattern, ignoreFor(pattern, [])).length) return '"ignore" in protected.yml skips every matching file'
  return `every matching file is in a folder that is skipped (${SKIPPED_FOLDERS.join(', ')}); name the folder in the pattern to protect it`
}

function collectPaths (rule, root, config) {
  const items = {}
  const found = rule.paths.map(pattern => glob(root, pattern, ignoreFor(pattern, config.ignore)).sort())
  const ignored = gitIgnored(root, found.flat())
  rule.paths.forEach((pattern, i) => {
    const files = found[i].filter(f => !ignored.has(f))
    if (!files.length) items[`file:${pattern}`] = { missing: found[i].length ? 'Git ignores every matching file, so none reaches a pull request' : whyNoFile(root, pattern, config.ignore) }
    for (const f of files) {
      const data = fs.readFileSync(path.join(root, f))
      const content = decode(data)
      items[`file:${toPosix(f)}`] = {
        ...(content ? { hash: hashText(content.text, content.encoding), value: normaliseText(content.text) } : { hash: sha256(data), value: `binary file, ${data.length} bytes` }),
        file: toPosix(f)
      }
    }
  })
  return items
}

/** A JSON number without its formatting: "1.50" and "15e-1" are the same value. */
function decimal (source) {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(source)
  if (!m) return source
  const [, sign, int, fraction = '', exponent = '0'] = m
  const digits = (int + fraction).replace(/^0+/, '')
  const significant = digits.replace(/0+$/, '')
  return significant ? `${sign}${significant}e${Number(exponent) - fraction.length + digits.length - significant.length}` : '0'
}

/** JSON.parse that accepts a byte order mark and keeps numbers JavaScript would round, such as long ids. */
function parseJson (text) {
  return JSON.parse(text.replace(/^\uFEFF/, ''), (key, value, { source }) =>
    typeof value === 'number' && decimal(source) !== decimal(String(value)) ? JSON.rawJSON(source) : value)
}

/** RFC 6901 JSON pointer lookup. */
function getPointer (obj, pointer) {
  if (pointer === '') return { found: true, value: obj }
  if (!pointer.startsWith('/')) return { found: false }
  let node = obj
  for (const raw of pointer.slice(1).split('/')) {
    const part = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    const known = Array.isArray(node) ? /^(0|[1-9]\d*)$/.test(part) && Number(part) < node.length : !!node && typeof node === 'object' && Object.hasOwn(node, part)
    if (!known) return { found: false }
    node = node[part]
  }
  return { found: true, value: node }
}

function whyNoPointer (pointer) {
  if (pointer === '/') return 'pointer not found (for the whole file, use "")'
  return pointer.startsWith('/') ? 'pointer not found' : 'a JSON pointer starts with "/"'
}

function collectJson (rule, root) {
  const items = {}
  for (const { file, pointers } of rule.json) {
    const abs = path.join(root, file)
    let data = null
    let err = null
    try {
      const content = decode(fs.readFileSync(abs))
      if (!content) throw new Error('not a text file')
      data = parseJson(content.text)
    } catch (e) { err = fs.existsSync(abs) ? `invalid JSON: ${e.message}` : 'file not found' }
    for (const p of pointers) {
      const key = `json:${toPosix(file)}#${p}`
      const where = { file: toPosix(file) }
      if (err) { items[key] = { missing: err, ...where }; continue }
      const r = getPointer(data, p)
      items[key] = r.found ? { hash: hashJson(r.value), value: prettyJson(r.value), ...where } : { missing: whyNoPointer(p), ...where }
    }
  }
  return items
}

module.exports = { collectPaths, collectJson, listFiles, gitIgnored, getPointer, parseJson, toPosix }
