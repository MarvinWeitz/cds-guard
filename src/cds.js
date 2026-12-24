'use strict'
const path = require('node:path')
const fs = require('node:fs')
const { createRequire } = require('node:module')
const { hashJson, prettyJson } = require('./hash')

/**
 * Prefer the project's own @sap/cds so hashes match what the app compiles with. One that is
 * installed but does not load is an error: another copy could compile the model differently.
 */
function resolveCds (cdsRoot, from = cdsRoot) {
  for (const origin of [path.join(from, 'package.json'), path.join(cdsRoot, 'package.json'), __filename]) {
    const require = createRequire(origin)
    let file
    try { file = require.resolve('@sap/cds') } catch { continue }
    try { return require(file) } catch (e) { throw new Error(`cannot load @sap/cds from ${path.dirname(file)}: ${String(e.message).split('\n')[0]}`) }
  }
  throw new Error('@sap/cds not found. Install it in the project (npm i -D @sap/cds).')
}

let cached = null
async function loadModel (cdsRoot, model = [], { cdsFrom } = {}) {
  if (cached && cached.root === cdsRoot) return cached
  if (!fs.existsSync(cdsRoot)) throw new Error(`cds.root "${cdsRoot}" does not exist`)
  const cds = resolveCds(cdsRoot, cdsFrom)
  const rootBefore = cds.root
  cds.root = cdsRoot
  let csn = null
  try {
    // A fresh resolve cache per run, so files added since the last run are found.
    const files = cds.resolve(model.length ? model.map(m => path.resolve(cdsRoot, m)) : '*', { cache: {} })
    if (files && files.length) csn = await cds.load(files, { silent: true })
  } finally {
    cds.root = rootBefore
  }
  if (!csn) throw new Error(`No CDS model found under ${cdsRoot}`)
  cached = { root: cdsRoot, csn, version: cds.version }
  return cached
}

// CSN properties that map names to nodes. A key in them is a name, so "doc" or "$x" is an element there.
const NAME_MAPS = new Set(['elements', 'actions', 'params', 'enum', 'mixin', 'args'])
// One of these next to "=" makes an annotation value an expression.
const EXPRESSION = ['ref', 'xpr', 'func', 'args', 'val', 'list', 'cast', 'SELECT', 'SET']

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
const mapValues = (o, fn) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fn(v)]))

/** An annotation value as it is, except for the source text of an expression, which @sap/cds 10 no longer adds. */
function cleanAnnotation (value) {
  if (Array.isArray(value)) return value.map(cleanAnnotation)
  if (!isMap(value)) return value
  const { '=': source, ...rest } = value
  return mapValues(EXPRESSION.some(k => k in rest) ? rest : value, cleanAnnotation)
}

/**
 * A CSN node without the compiler's own "$" properties, which differ between @sap/cds versions, and on
 * request without annotations and doc comments. Calls onType with each type the node names.
 */
function cleanNode (node, ignoreAnnotations, onType) {
  const clean = n => cleanNode(n, ignoreAnnotations, onType)
  if (Array.isArray(node)) return node.map(clean)
  if (!isMap(node)) return node
  return Object.fromEntries(Object.entries(node).flatMap(([key, value]) => {
    if (key.startsWith('@')) return ignoreAnnotations ? [] : [[key, cleanAnnotation(value)]]
    if (key.startsWith('$') || (key === 'doc' && ignoreAnnotations)) return []
    if (key === 'type' || key === 'targetAspect') onType(value)
    return [[key, NAME_MAPS.has(key) && isMap(value) ? mapValues(value, clean) : clean(value)]]
  }))
}

/**
 * What a type name or "type of" reference stands for, or null for built-in types. Entities are left
 * out like association targets: they are items of their own.
 */
function namedType (csn, type) {
  const [name, ...steps] = typeof type === 'string' ? [type] : (type && type.ref) || []
  const def = name && Object.hasOwn(csn.definitions, name) ? csn.definitions[name] : null
  if (!def) return null
  if (steps.length) return { name, key: `${name}:${steps.join('.')}`, node: steps.reduce((node, step) => node && member(csn, node, step), def) }
  return def.kind === 'entity' ? null : { name, key: name, node: def }
}

/** The element, action or parameter of a node, also inside an array or a named type. */
function member (csn, node, name) {
  for (const seen = new Set(); node && !seen.has(node);) {
    seen.add(node)
    for (const map of ['elements', 'actions', 'params']) if (node[map] && Object.hasOwn(node[map], name)) return node[map][name]
    const type = node.type && namedType(csn, node.type)
    node = node.items || (type && type.node)
  }
  return null
}

/**
 * Resolve "ns.Entity" or a path below it: an element (also nested), a bound action or a parameter.
 * "ns.Entity.items" can be both a generated entity and the element it comes from; then `element` is set too.
 */
function resolveTarget (csn, name) {
  const defs = csn.definitions || {}
  const def = Object.hasOwn(defs, name) ? defs[name] : null
  const parts = name.split('.')
  for (let i = parts.length - 1; i > 0; i--) {
    const owner = parts.slice(0, i).join('.')
    if (!Object.hasOwn(defs, owner)) continue
    const node = parts.slice(i).reduce((n, part) => n && member(csn, n, part), defs[owner])
    if (node) return def ? { def, element: node } : { def: node }
  }
  return def && { def }
}

/** What is hashed for a CDS item: its node, and under "$types" every named type it uses, also indirectly. */
function cdsContent (csn, name, { def, element }, ignoreAnnotations) {
  const used = []
  const clean = node => cleanNode(node, ignoreAnnotations, type => used.push(type))
  const content = clean(def)
  if (element) content.$element = clean(element)
  const types = {}
  // clean() adds the types a type uses to the list while it is walked.
  for (const type of used) {
    const t = namedType(csn, type)
    if (t && t.node && t.name !== name && !Object.hasOwn(types, t.key)) types[t.key] = clean(t.node)
  }
  if (Object.keys(types).length) content.$types = types
  return content
}

/**
 * "@UI.LineItem" matches the key itself, qualified variants (@UI.LineItem#Q) and
 * flattened sub-keys (@UI.HeaderInfo.TypeName for "@UI.HeaderInfo").
 */
function pickAnnotation (node, anno) {
  const out = {}
  for (const k of Object.keys(node)) {
    if (k === anno || k.startsWith(anno + '.') || k.startsWith(anno + '#')) out[k] = cleanAnnotation(node[k])
  }
  return out
}

/** Where a definition or element is declared, relative to the repository root. */
function locate (node, root, cdsRoot) {
  const loc = node && node.$location
  if (!loc || !loc.file) return {}
  const abs = path.resolve(cdsRoot, loc.file)
  let rel = path.relative(root, abs)
  // @sap/cds reports locations from the real path, which differs behind symlinks (macOS /var)
  // and Windows short names (RUNNER~1).
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    try { rel = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(abs)) } catch { /* keep it */ }
  }
  return { file: rel.split(path.sep).join('/'), line: loc.line }
}

async function collectCds (rule, config, root = config.cdsRoot) {
  const items = {}
  if (!rule.cds.length && !rule.annotations.length) return items
  const { csn } = await loadModel(config.cdsRoot, config.cdsModel, { cdsFrom: config.cdsFrom })
  const item = (value, where) => ({ hash: hashJson(value), value: prettyJson(value), ...where })
  for (const name of rule.cds) {
    const key = `cds:${name}`
    const t = resolveTarget(csn, name)
    if (!t) { items[key] = { missing: 'not found in CDS model (deleted or renamed?)' }; continue }
    const where = locate(t.def, root, config.cdsRoot)
    items[key] = item(cdsContent(csn, name, t, rule.ignoreAnnotations), where)
    if (t.def.kind !== 'service' && t.def.kind !== 'context') continue
    // Everything in a service or context is an item too, so check names the definition that changed.
    for (const inner of Object.keys(csn.definitions).filter(n => n.startsWith(`${name}.`))) {
      const it = resolveTarget(csn, inner)
      const at = locate(it.def, root, config.cdsRoot)
      const inProject = at.file && !/^\.\.\/|(^|\/)node_modules\//.test(at.file)
      items[`cds:${inner}`] = item(cdsContent(csn, inner, it, rule.ignoreAnnotations), inProject ? at : where)
    }
  }
  for (const spec of rule.annotations) {
    const key = `annotation:${spec}`
    const m = /^(.+?):(@.+)$/.exec(spec)
    if (!m) throw new Error(`rule "${rule.id}": annotation "${spec}" must look like "ns.Entity[.element]:@Term"`)
    const t = resolveTarget(csn, m[1])
    if (!t) { items[key] = { missing: `target "${m[1]}" not found in CDS model` }; continue }
    const picked = pickAnnotation(t.def, m[2])
    const onElement = t.element ? pickAnnotation(t.element, m[2]) : {}
    if (Object.keys(onElement).length) picked.$element = onElement
    if (!Object.keys(picked).length) { items[key] = { missing: `annotation ${m[2]} not present on ${m[1]}` }; continue }
    items[key] = item(picked, locate(t.def, root, config.cdsRoot))
  }
  return items
}

function resetCache () { cached = null }

module.exports = { collectCds, loadModel, resolveTarget, pickAnnotation, resetCache }
