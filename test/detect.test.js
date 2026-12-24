'use strict'
// Changes that must be noticed, and changes that must not.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { project } = require('./helpers')
const { loadConfig } = require('../src/config')
const { lock } = require('../src/lock')
const { check } = require('../src/check')
const { parseMarkers } = require('../src/markers')
const { getPointer, parseJson } = require('../src/files')

const SCHEMA = 'db/schema.cds'
const SERVICE = 'srv/service.cds'

/** A project with one rule, given as YAML lines, and its lock file. */
async function locked (t, rule, { fixture, files = {}, before = '' } = {}) {
  const p = project(t, fixture)
  for (const [file, data] of Object.entries(files)) p.write(file, data)
  p.write('.guard/protected.yml', `version: 1\n${before}rules:\n  - id: r\n    ${rule.join('\n    ')}\n`)
  p.lock = async () => (await lock(p.dir, loadConfig(p.dir))).problems.flatMap(x => x.missing)
  p.check = async () => check(p.dir, loadConfig(p.dir))
  p.problems = async () => (await p.check()).violations.flatMap(v => v.problems.map(x => `${x.kind} ${x.item}`))
  assert.deepEqual(await p.lock(), [])
  assert.deepEqual(await p.problems(), [])
  return p
}

/** Lock a CDS item, make one edit, and compare what check reports. */
function cdsChange (name, rule, file, from, to, expected) {
  test(name, async t => {
    const p = await locked(t, rule, { fixture: 'hashes' })
    p.edit(file, from, to)
    assert.deepEqual(await p.problems(), expected)
  })
}

cdsChange('a changed $Type in an annotation', ['annotations: [ "my.Catalog.Orders:@UI.LineItem" ]'],
  SERVICE, "'UI.DataField'", "'UI.DataFieldWithUrl'", ['changed annotation:my.Catalog.Orders:@UI.LineItem'])
cdsChange('an element with a name that starts with $', ['cds: [ my.Orders ]'],
  SCHEMA, '![$tag] : String;', '![$tag] : String(5);', ['changed cds:my.Orders'])
cdsChange('an element called doc without annotations', ['cds: [ my.Orders ]', 'ignoreAnnotations: true'],
  SCHEMA, 'doc     : String(10)', 'doc     : String(20)', ['changed cds:my.Orders'])
cdsChange('a new value in a named enum type', ['cds: [ my.Orders.status ]'],
  SCHEMA, "closed = 'C'", "closed = 'C'; lost = 'L'", ['changed cds:my.Orders.status'])
cdsChange('a changed field in a structured type', ['cds: [ my.Orders ]'],
  SCHEMA, 'street : String;', 'street : String(80);', ['changed cds:my.Orders'])
cdsChange('a changed type behind another type', ['cds: [ my.Orders.address ]'],
  SCHEMA, 'type City : String(40)', 'type City : Integer', ['changed cds:my.Orders.address'])
cdsChange('a changed element behind "type of"', ['cds: [ my.Orders.copy ]'],
  SCHEMA, "closed = 'C'", "closed = 'X'", ['changed cds:my.Orders.copy'])
cdsChange('a changed aspect behind a composition', ['cds: [ my.Orders ]'],
  SCHEMA, 'quantity : Integer', 'quantity : Decimal', ['changed cds:my.Orders'])
cdsChange('an annotation on a type, unless annotations are ignored', ['cds: [ my.Orders ]', 'ignoreAnnotations: true'],
  SCHEMA, 'type Status : String enum', "@title: 'State' type Status : String enum", [])
cdsChange('an unrelated type', ['cds: [ my.Orders.status ]'],
  SCHEMA, 'type City : String(40)', 'type City : String(50)', [])
cdsChange('an association target is an item of its own', ['cds: [ my.Orders.items ]', 'ignoreAnnotations: true'],
  SCHEMA, 'price   : Decimal(9, 2)', 'price   : Decimal(11, 2)', [])
cdsChange('the element behind a generated entity', ['cds: [ my.Orders.items ]'],
  SCHEMA, 'items   : Composition of many Item;', "items   : Composition of many Item @title: 'Items';", ['changed cds:my.Orders.items'])

cdsChange('a service: a new entity', ['cds: [ my.Catalog ]'],
  SERVICE, 'type Channel', 'entity Codes as projection on my.ref.Reasons;\n  type Channel', ['added cds:my.Catalog.Codes'])
cdsChange('a service: a removed action', ['cds: [ my.Catalog ]'],
  SERVICE, 'action submit (order : Orders:ID, channel : Channel) returns { stock : Integer };', '', ['removed cds:my.Catalog.submit'])
cdsChange('a service: a changed action parameter', ['cds: [ my.Catalog ]'],
  SERVICE, 'order : Orders:ID', 'order : String', ['changed cds:my.Catalog.submit'])
cdsChange('a context: a changed entity', ['cds: [ my.ref ]'],
  SCHEMA, '{ key code : Reason }', '{ key code : Reason; text : String }', ['changed cds:my.ref.Reasons'])

cdsChange('a bound action', ['cds: [ my.Orders.cancel ]'],
  SCHEMA, 'returns Address;', 'returns String;', ['changed cds:my.Orders.cancel'])
cdsChange('a parameter of a bound action', ['annotations: [ "my.Orders.cancel.reason:@title" ]'],
  SCHEMA, "'Reason'", "'Why'", ['changed annotation:my.Orders.cancel.reason:@title'])
cdsChange('an element of a named type', ['cds: [ my.Orders.address.street ]'],
  SCHEMA, 'street : String;', 'street : String(80);', ['changed cds:my.Orders.address.street'])

cdsChange('spaces in an annotation expression do not count', ['annotations: [ "my.Orders.stock:@UI.Hidden" ]'],
  SCHEMA, '(stock > 0)', '(  stock>0  )', [])
cdsChange('an annotation expression counts', ['annotations: [ "my.Orders.stock:@UI.Hidden" ]'],
  SCHEMA, '(stock > 0)', '(stock > 1)', ['changed annotation:my.Orders.stock:@UI.Hidden'])

test('pointing cds.model or cds.root somewhere else needs a new lock', async t => {
  const old = "namespace my.app;\nentity Prices { key ID : UUID; amount : Decimal(9, 2); }\n"
  const p = await locked(t, ['cds: [ my.app.Prices ]'], { files: { 'old/copy.cds': old, 'old/db/schema.cds': old }, before: 'cds: { model: [ db ] }\n' })
  p.edit('.guard/protected.yml', 'model: [ db ]', 'model: [ old/copy.cds ]')
  assert.deepEqual(await p.problems(), ['scope-changed (rule definition)'])
  p.edit('.guard/protected.yml', 'cds: { model: [ old/copy.cds ] }', 'cds: { root: old }')
  assert.deepEqual(await p.problems(), ['scope-changed (rule definition)'])
})

test('an @sap/cds that is installed but broken is an error, not replaced by another copy', async t => {
  const p = project(t)
  p.write('node_modules/@sap/cds/package.json', '{ "name": "@sap/cds", "version": "9.0.0", "main": "index.js" }')
  p.write('node_modules/@sap/cds/index.js', "require('no-such-dependency')\n")
  await assert.rejects(lock(p.dir, loadConfig(p.dir)), /cannot load @sap\/cds from .*cds: Cannot find module 'no-such-dependency'/)
})

test('binary and Latin-1 files', async t => {
  const png = (...end) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, ...end])
  const p = await locked(t, ['paths: [ "app/*.png", "app/*.properties" ]', 'markers: [ m ]'], {
    files: {
      'app/a.png': png(0xff, 0xfe),
      'app/a.properties': Buffer.from('name=\xf6\n', 'latin1'),
      'srv/a.properties': Buffer.from('# @protected-begin m\nname=\xf6\n# @protected-end\n', 'latin1')
    }
  })
  p.write('app/a.properties', Buffer.from('name=\xf6  \r\n', 'latin1'))
  assert.deepEqual(await p.problems(), [], 'line endings and trailing spaces')
  p.write('app/a.png', png(0xff, 0xfd))
  p.write('app/a.properties', Buffer.from('name=\xe4\n', 'latin1'))
  p.write('srv/a.properties', Buffer.from('# @protected-begin m\nname=\xe4\n# @protected-end\n', 'latin1'))
  assert.deepEqual(await p.problems(), ['changed marker:m@srv/a.properties', 'changed file:app/a.png', 'changed file:app/a.properties'])
  p.write('app/a.properties', 'name=\xf6\n')
  assert.ok((await p.problems()).includes('changed file:app/a.properties'), 'the same text in UTF-8')
})

test('each comment style closes a block', () => {
  for (const [begin, end] of [
    ['// @protected-begin x', '// @protected-end'],
    ['# @protected-begin x', '# @protected-end x'],
    ['-- @protected-begin x', '-- @protected-end'],
    ['/* @protected-begin x */', '/* @protected-end */'],
    ['/*@protected-begin x*/', '/*@protected-end*/'],
    ['<!-- @protected-begin x -->', '<!-- @protected-end -->'],
    ['<!--@protected-begin x-->', '<!--@protected-end x-->'],
    ['"! @protected-begin x', '* @protected-end']
  ]) {
    assert.deepEqual(parseMarkers(`a\n${begin}\nb\n${end}\nc`), { blocks: [{ id: 'x', line: 2, body: 'b' }], errors: [] }, begin)
  }
})

test('code on a line with a marker belongs to the block', () => {
  const bodies = text => parseMarkers(text).blocks.map(b => b.body)
  assert.deepEqual(bodies('/* @protected-begin x */ a = 1 /* @protected-end */'), ['/* @protected-begin x */ a = 1 /* @protected-end */'])
  assert.deepEqual(bodies('a = 1 // @protected-begin x\nb\n} // @protected-end'), ['a = 1 // @protected-begin x\nb\n} // @protected-end'])
  assert.deepEqual(bodies('// @protected-begin x\n// @protected-end'), [''])
})

test('a marker without an id, and words that only start like a marker', () => {
  assert.deepEqual(parseMarkers('// @protected-begin\n').errors.map(e => e.message), ['@protected-begin without an id'])
  assert.deepEqual(parseMarkers('// @protected-ending\n// @protected-begin-note x\n'), { blocks: [], errors: [] })
})

test('markers are found in every file type', async t => {
  const block = '-- @protected-begin m\nx\n-- @protected-end\n'
  const files = { 'db/src/calc.hdbprocedure': block, 'app/style.css': block, 'Dockerfile': block }
  const p = await locked(t, ['markers: [ m ]'], { files: { ...files, 'README.md': block } })
  for (const file of Object.keys(files)) p.edit(file, 'x', 'y')
  p.edit('README.md', 'x', 'y')
  assert.deepEqual(await p.problems(), ['changed marker:m@Dockerfile', 'changed marker:m@app/style.css', 'changed marker:m@db/src/calc.hdbprocedure'])
  await locked(t, ['markers: [ m ]', 'markerFiles: [ "docs/*.md", "!docs/old.md" ]'], { files: { 'docs/a.md': block, 'docs/old.md': 'x' + block } })
})

test('a marker no rule names is a warning', async t => {
  const p = await locked(t, ['paths: [ srv/tax.js ]'])
  // The project has no approvers, which gives warnings of its own.
  const markers = async () => (await p.check()).warnings.filter(w => /marker/.test(w))
  assert.equal((await p.check()).ok, true)
  assert.deepEqual(await markers(), ['srv/tax.js:2: no rule protects the marker block "tax-calc"'])
  p.write('.guard/protected.yml', p.read('.guard/protected.yml') + 'ignore: [ "srv/**" ]\n')
  assert.deepEqual(await markers(), [])
})

test('generated folders are skipped unless a pattern names them', async t => {
  const block = '// @protected-begin m\nx\n// @protected-end\n'
  const files = { 'srv/a.js': block, 'apps/x/gen/srv/a.js': block, 'gen/a.js': block, 'app/dist/lib.js': 'x\n', 'app/lib.js': 'x\n' }
  const p = await locked(t, ['markers: [ m ]', 'paths: [ "app/*.js", "app/dist/*.js" ]'], { files })
  assert.deepEqual(Object.keys(JSON.parse(p.read('.guard/locks/r.lock')).items), ['file:app/dist/lib.js', 'file:app/lib.js', 'marker:m@srv/a.js'])
})

test('a pattern without files says why', async t => {
  const p = await locked(t, ['paths: [ srv/tax.js ]'], { files: { 'app/dist/lib.js': 'x' }, before: 'ignore: [ "test/**" ]\n' })
  p.write('test/a.js', 'x')
  const why = async pattern => { p.write('.guard/protected.yml', p.read('.guard/protected.yml').replace(/paths: .*/, `paths: [ "${pattern}" ]`)); return (await p.lock()).join() }
  assert.match(await why('srv'), /this is a folder; use "srv\/\*\*"/)
  assert.match(await why('nope/*.js'), /no file matches this pattern/)
  assert.match(await why('**/lib.js'), /in a folder that is skipped \(node_modules, gen, dist\); name the folder/)
  assert.match(await why('test/a.js'), /"ignore" in protected\.yml skips every matching file/)
  assert.match(await why('.guard/protected.yml'), /the guard owners approve them/)
})

test('files that Git ignores are not items', async t => {
  const p = project(t)
  execFileSync('git', ['init', '--quiet'], { cwd: p.dir })
  p.write('.gitignore', '*.local.js\n')
  p.write('srv/a.local.js', '// @protected-begin tax-calc\nx\n// @protected-end\n')
  p.write('srv/kept.local.js', 'x\n')
  execFileSync('git', ['add', '-f', 'srv/kept.local.js'], { cwd: p.dir, stdio: 'pipe' })
  p.write('.guard/protected.yml', 'version: 1\nrules:\n  - id: r\n    markers: [ tax-calc ]\n    paths: [ "srv/*" ]\n')
  await lock(p.dir, loadConfig(p.dir))
  assert.deepEqual(Object.keys(JSON.parse(p.read('.guard/locks/r.lock')).items), ['file:srv/kept.local.js', 'file:srv/tax.js', 'marker:tax-calc@srv/tax.js'])
  p.edit('.guard/protected.yml', 'srv/*', 'srv/a.local.js')
  assert.match((await lock(p.dir, loadConfig(p.dir))).problems[0].missing.join(), /Git ignores every matching file/)
})

test('links to folders are not followed, so a loop does not repeat items', async t => {
  const p = project(t)
  fs.symlinkSync(p.dir, path.join(p.dir, 'srv', 'loop'), 'junction')
  p.write('.guard/protected.yml', 'version: 1\nrules:\n  - id: r\n    markers: [ tax-calc ]\n    paths: [ "srv/**" ]\n')
  await lock(p.dir, loadConfig(p.dir))
  assert.deepEqual(Object.keys(JSON.parse(p.read('.guard/locks/r.lock')).items), ['file:srv/tax.js', 'marker:tax-calc@srv/tax.js'])
})

test('a link to a file is read like a file', { skip: os.platform() === 'win32' && 'links to files need extra rights on Windows' }, async t => {
  const p = project(t)
  fs.symlinkSync('tax.js', path.join(p.dir, 'srv', 'link.js'))
  p.write('.guard/protected.yml', 'version: 1\nrules:\n  - id: r\n    paths: [ "srv/*" ]\n')
  await lock(p.dir, loadConfig(p.dir))
  assert.deepEqual(Object.keys(JSON.parse(p.read('.guard/locks/r.lock')).items), ['file:srv/link.js', 'file:srv/tax.js'])
})

test('JSON values: $ keys, long numbers, __proto__ and a byte order mark', async t => {
  const json = '\uFEFF{ "$schema": "a", "id": 12345678901234567890, "o": { "__proto__": 1, "$ref": "x" }, "n": 1.5 }'
  const p = await locked(t, ['json: [ { file: c.json, pointers: [ /$schema, /id, /o, /n ] } ]'], { files: { 'c.json': json } })
  p.write('c.json', json.replace('1.5', '15e-1').replace('\uFEFF', ''))
  assert.deepEqual(await p.problems(), [], 'the same number in another format, and no byte order mark')
  p.write('c.json', json.replace('"a"', '"b"').replace('67890', '67891').replace('"x"', '"y"'))
  assert.deepEqual(await p.problems(), ['changed json:c.json#/$schema', 'changed json:c.json#/id', 'changed json:c.json#/o'])
  p.write('c.json', json.replace('"__proto__": 1', '"__proto__": 2'))
  assert.deepEqual(await p.problems(), ['changed json:c.json#/o'])
})

test('JSON pointers only find what is in the file', () => {
  const data = parseJson('{ "": 1, "list": ["a", "b"] }')
  assert.deepEqual(getPointer(data, ''), { found: true, value: data })
  assert.deepEqual(getPointer(data, '/'), { found: true, value: 1 })
  assert.deepEqual(getPointer(data, '/list/1'), { found: true, value: 'b' })
  for (const p of ['/constructor', '/list/toString', '/list/length', '/list/01', '/list/2', '/list/0/length', 'list']) {
    assert.deepEqual(getPointer(data, p), { found: false }, p)
  }
})
