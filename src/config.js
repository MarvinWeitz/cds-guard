'use strict'
const fs = require('node:fs')
const path = require('node:path')
const YAML = require('yaml')
const { command } = require('./repo')

const GUARD_DIR = '.guard'
const CONFIG_FILE = 'protected.yml'

class ConfigError extends Error {}

function configPath (root) { return path.join(root, GUARD_DIR, CONFIG_FILE) }

const KEYS = {
  config: ['version', 'cds', 'guardOwners', 'guardPaths', 'ignore', 'rules'],
  cds: ['root', 'model'],
  rule: ['id', 'description', 'cds', 'annotations', 'ignoreAnnotations', 'markers', 'marker', 'markerFiles', 'paths', 'json', 'approvers'],
  json: ['file', 'pointers']
}

function isObject (v) { return !!v && typeof v === 'object' && !Array.isArray(v) }

/** A mistyped key would silently protect less, so every unknown key is an error. */
function checkKeys (obj, known, where) {
  const unknown = Object.keys(obj).filter(k => !known.includes(k))
  if (unknown.length) throw new ConfigError(`${where}: unknown key ${unknown.map(k => `"${k}"`).join(', ')} (known keys: ${known.join(', ')})`)
}

function asList (v, field, where) {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw new ConfigError(`${where}: "${field}" must be a list`)
  return v
}

/** A list of names, paths or patterns. */
function asStrings (v, field, where) {
  return asList(v, field, where).map((s, i) => {
    if ((typeof s !== 'string' && typeof s !== 'number') || s === '') throw new ConfigError(`${where}: "${field}" entry ${i + 1} must be text`)
    return String(s)
  })
}

function parseRule (r, i) {
  if (!isObject(r)) throw new ConfigError(`rules[${i}] must be an object`)
  const id = r.id === undefined || r.id === null ? '' : String(r.id)
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) throw new ConfigError(`rules[${i}]: "id" is required (letters, digits, . _ -)`)
  const where = `rule "${id}"`
  checkKeys(r, KEYS.rule, where)
  if (r.marker !== undefined && r.markers !== undefined) throw new ConfigError(`${where}: use "markers" or "marker", not both`)
  if (r.ignoreAnnotations !== undefined && r.ignoreAnnotations !== null && typeof r.ignoreAnnotations !== 'boolean') throw new ConfigError(`${where}: "ignoreAnnotations" must be true or false`)
  const rule = {
    id,
    description: r.description || '',
    cds: asStrings(r.cds, 'cds', where),
    annotations: asStrings(r.annotations, 'annotations', where),
    ignoreAnnotations: !!r.ignoreAnnotations,
    markers: asStrings(r.markers ?? (r.marker ? [r.marker] : []), 'markers', where),
    markerFiles: asStrings(r.markerFiles, 'markerFiles', where),
    paths: asStrings(r.paths, 'paths', where),
    json: asList(r.json, 'json', where).map((j, k) => {
      if (!isObject(j) || !j.file || !Array.isArray(j.pointers)) throw new ConfigError(`${where}: json[${k}] needs "file" and "pointers"`)
      checkKeys(j, KEYS.json, `${where}: json[${k}]`)
      return { file: String(j.file), pointers: j.pointers.map(String) }
    }),
    approvers: asStrings(r.approvers, 'approvers', where)
  }
  const total = rule.cds.length + rule.annotations.length + rule.markers.length + rule.paths.length + rule.json.length
  if (!total) throw new ConfigError(`${where} protects nothing (add cds, annotations, markers, paths or json)`)
  return rule
}

function loadConfig (root) {
  const file = configPath(root)
  if (!fs.existsSync(file)) throw new ConfigError(`No config found at ${path.relative(process.cwd(), file) || file}. Run "${command('init', root)}".`)
  let raw
  try { raw = YAML.parse(fs.readFileSync(file, 'utf8')) || {} } catch (e) { throw new ConfigError(`Cannot parse ${CONFIG_FILE}: ${e.message}`) }
  if (raw.version !== 1) throw new ConfigError(`${CONFIG_FILE}: "version: 1" is required`)
  checkKeys(raw, KEYS.config, CONFIG_FILE)
  const cds = raw.cds ?? {}
  if (!isObject(cds)) throw new ConfigError(`${CONFIG_FILE}: "cds" must have "root" or "model" below it`)
  checkKeys(cds, KEYS.cds, `${CONFIG_FILE}: cds`)
  if (cds.root && typeof cds.root !== 'string') throw new ConfigError(`${CONFIG_FILE}: "cds.root" must be a folder`)
  const rules = asList(raw.rules, 'rules', CONFIG_FILE).map(parseRule)
  const ids = new Map()
  for (const { id } of rules) {
    const other = ids.get(id.toLowerCase())
    if (other === id) throw new ConfigError(`duplicate rule id "${id}"`)
    if (other) throw new ConfigError(`rule ids "${other}" and "${id}" differ only in upper and lower case, so they would share a lock file on Windows and macOS`)
    ids.set(id.toLowerCase(), id)
  }
  return {
    version: 1,
    cdsRoot: path.resolve(root, cds.root || '.'),
    cdsModel: asStrings(cds.model, 'cds.model', CONFIG_FILE),
    guardOwners: asStrings(raw.guardOwners, 'guardOwners', CONFIG_FILE),
    guardPaths: asStrings(raw.guardPaths, 'guardPaths', CONFIG_FILE),
    ignore: asStrings(raw.ignore, 'ignore', CONFIG_FILE),
    rules
  }
}

module.exports = { loadConfig, configPath, ConfigError, GUARD_DIR, CONFIG_FILE }
