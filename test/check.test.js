'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const { project, run } = require('./helpers')
const { loadConfig } = require('../src/config')
const { lock } = require('../src/lock')
const { check, formatText, formatJson, formatJunit } = require('../src/check')

async function lockedProject (t) {
  const p = project(t)
  const r = await lock(p.dir, loadConfig(p.dir))
  assert.deepEqual(r.problems, [])
  return p
}

async function problems (p) {
  const result = await check(p.dir, loadConfig(p.dir))
  return result.violations.flatMap(v => v.problems.map(x => `${v.rule} ${x.kind} ${x.item}`))
}

test('a freshly locked project passes', async t => {
  const p = await lockedProject(t)
  assert.deepEqual(await problems(p), [])
})

test('a rule without lock file fails', async t => {
  const p = project(t)
  const list = await problems(p)
  assert.ok(list.includes('pricing-model unlocked .guard/locks/pricing-model.lock'))
})

test('changing a protected element fails', async t => {
  const p = await lockedProject(t)
  p.edit('db/schema.cds', 'netAmount : Decimal(9, 2)', 'netAmount : Decimal(11, 2)')
  assert.deepEqual(await problems(p), ['pricing-model changed cds:my.app.Orders.netAmount'])
})

test('changing an unprotected element of the same entity passes', async t => {
  const p = await lockedProject(t)
  p.edit('db/schema.cds', 'note      : String;', 'note      : String(500);\n      extra : Integer;')
  assert.deepEqual(await problems(p), [])
})

test('reformatting CDS source passes', async t => {
  const p = await lockedProject(t)
  p.edit('db/schema.cds', 'entity Prices {\n  key ID     : UUID;', '// a comment\nentity Prices\n{\n  key   ID : UUID ;')
  assert.deepEqual(await problems(p), [])
})

test('an annotation added from another file fails', async t => {
  const p = await lockedProject(t)
  p.write('srv/extra.cds', "using my.app from '../db/schema';\nannotate app.Orders with @UI.LineItem #Compact: [{ Value: note }];\n")
  assert.deepEqual(await problems(p), ['pricing-model changed annotation:my.app.Orders:@UI.LineItem'])
})

test('a flattened sub-annotation change is detected', async t => {
  const p = await lockedProject(t)
  p.edit('app/orders/annotations.cds', "TypeNamePlural: 'Orders'", "TypeNamePlural: 'Purchase orders'")
  assert.deepEqual(await problems(p), ['pricing-model changed annotation:my.app.Orders:@UI.HeaderInfo'])
})

test('a renamed entity is reported as missing', async t => {
  const p = await lockedProject(t)
  p.edit('db/schema.cds', 'entity Prices', 'entity PriceList')
  assert.deepEqual(await problems(p), ['pricing-model missing cds:my.app.Prices'])
})

test('editing a marker block fails, editing around it passes', async t => {
  const p = await lockedProject(t)
  p.edit('srv/tax.js', 'module.exports = function tax (net) {', '// new header\nmodule.exports = function tax (net) {')
  assert.deepEqual(await problems(p), [])
  p.edit('srv/tax.js', 'const rate = 0.19', 'const rate = 0.07')
  assert.deepEqual(await problems(p), ['tax-formula changed marker:tax-calc@srv/tax.js'])
})

test('line endings and trailing spaces inside a marker block do not count', async t => {
  const p = await lockedProject(t)
  p.write('srv/tax.js', p.read('srv/tax.js').replace(/\n/g, '   \r\n'))
  assert.deepEqual(await problems(p), [])
})

test('removing the end marker fails', async t => {
  const p = await lockedProject(t)
  p.edit('srv/tax.js', '  // @protected-end\n', '')
  const list = await problems(p)
  assert.ok(list.some(x => x.startsWith('tax-formula missing marker:tax-calc@srv/tax.js')), list.join('\n'))
  assert.ok(list.includes('tax-formula removed marker:tax-calc@srv/tax.js'))
})

test('a second block with the same id is reported', async t => {
  const p = await lockedProject(t)
  p.write('srv/other.js', '// @protected-begin tax-calc\nconst x = 1\n// @protected-end tax-calc\n')
  assert.deepEqual(await problems(p), ['tax-formula added marker:tax-calc@srv/other.js'])
})

test('protected files and JSON pointers', async t => {
  const p = await lockedProject(t)
  p.edit('app/orders/webapp/manifest.json', '"title": "Orders"', '"title": "All orders"')
  assert.deepEqual(await problems(p), [], 'unprotected JSON value')
  p.edit('app/orders/webapp/manifest.json', '"id": "my.app.orders"', '"id": "my.app.orders2"')
  p.edit('app/orders/webapp/annotations.xml', '</edmx:Edmx>', '<x/></edmx:Edmx>')
  assert.deepEqual((await problems(p)).sort(), [
    'frozen-ui changed file:app/orders/webapp/annotations.xml',
    'frozen-ui changed json:app/orders/webapp/manifest.json#/sap.app/id'
  ])
})

test('a new file matching a protected glob is reported', async t => {
  const p = await lockedProject(t)
  p.write('app/orders/webapp/more.xml', '<a/>')
  assert.deepEqual(await problems(p), ['frozen-ui added file:app/orders/webapp/more.xml'])
})

test('changing what a rule protects needs a re-lock, changing approvers does not', async t => {
  const p = await lockedProject(t)
  p.edit('.guard/protected.yml', 'approvers: [ bob@example.com ]', 'approvers: [ carol@example.com ]')
  assert.deepEqual(await problems(p), [])
  p.edit('.guard/protected.yml', 'markerFiles: [ "srv/**/*.js" ]', 'markerFiles: [ "**/*.js" ]')
  assert.deepEqual(await problems(p), ['tax-formula scope-changed (rule definition)'])
})

test('ignoreAnnotations protects the structure only', async t => {
  const p = project(t)
  p.edit('.guard/protected.yml', 'cds: [ my.app.Prices, my.app.Orders.netAmount ]', 'cds: [ my.app.Prices, my.app.Orders.netAmount ]\n    ignoreAnnotations: true')
  p.edit('.guard/protected.yml', '    annotations: [ "my.app.Orders:@UI.LineItem", "my.app.Orders:@UI.HeaderInfo" ]\n', '')
  await lock(p.dir, loadConfig(p.dir))
  p.edit('db/schema.cds', "@title: 'Net amount'", "@title: 'Net'")
  assert.deepEqual(await problems(p), [])
  p.edit('db/schema.cds', 'Decimal(9, 2) @title', 'Decimal(10, 2) @title')
  assert.deepEqual(await problems(p), ['pricing-model changed cds:my.app.Orders.netAmount'])
})

test('lock refuses items that do not exist', async t => {
  const p = project(t)
  p.edit('.guard/protected.yml', 'my.app.Prices,', 'my.app.Nope,')
  const r = await lock(p.dir, loadConfig(p.dir), { rules: ['pricing-model'] })
  assert.equal(r.written.length, 0)
  assert.match(r.problems[0].missing[0], /cds:my.app.Nope/)
})

test('a rule removed without its lock file fails', async t => {
  const p = await lockedProject(t)
  p.edit('.guard/protected.yml', p.read('.guard/protected.yml').match(/ {2}- id: tax-formula[\s\S]*?bob@example.com \]\n/)[0], '')
  const result = await check(p.dir, loadConfig(p.dir))
  assert.equal(result.ok, false)
  assert.deepEqual(await problems(p), ['tax-formula orphan .guard/locks/tax-formula.lock'])
  assert.match(formatText(result), /delete \.guard\/locks\/tax-formula\.lock, commit that and get approval/)
  fs.rmSync(path.join(p.dir, '.guard/locks/tax-formula.lock'))
  assert.deepEqual(await problems(p), [])
})

test('missing approvers are warnings', async t => {
  const p = await lockedProject(t)
  const warnings = async () => (await check(p.dir, loadConfig(p.dir))).warnings.join('\n')
  assert.match(await warnings(), /no generated approver file found/)
  await run(['codeowners', '--root', p.dir, '--write'])
  assert.equal(await warnings(), '')
  p.edit('.guard/protected.yml', 'guardOwners: [ "@org/leads" ]', 'guardOwners: []')
  await run(['codeowners', '--root', p.dir, '--write'])
  assert.match(await warnings(), /"guardOwners" is empty/)
  assert.match(await warnings(), /no approvers for rule "frozen-ui"/)
})

test('a failing rule locked by another version says so', async t => {
  const p = await lockedProject(t)
  for (const id of ['tax-formula', 'frozen-ui']) p.write(`.guard/locks/${id}.lock`, p.read(`.guard/locks/${id}.lock`).replace(/"tool": ".*"/, '"tool": "0.0.1"'))
  const warnings = async () => (await check(p.dir, loadConfig(p.dir))).warnings.join('\n')
  assert.doesNotMatch(await warnings(), /0\.0\.1/, 'silent while the hashes match')
  p.edit('srv/tax.js', '0.19', '0.2')
  assert.match(await warnings(), /^rule "tax-formula": locked with cds-guard 0\.0\.1, now /m)
})

test('cds.model limits which CDS files are loaded', async t => {
  const p = project(t)
  p.edit('.guard/protected.yml', 'version: 1\n', 'version: 1\ncds:\n  model: [ db ]\n')
  const r = await lock(p.dir, loadConfig(p.dir), { rules: ['pricing-model'] })
  assert.match(r.problems[0].missing.join(), /@UI.LineItem not present/)
})

test('problems point at the file and line of the changed item', async t => {
  const p = await lockedProject(t)
  p.edit('db/schema.cds', 'netAmount : Decimal(9, 2)', 'netAmount : Decimal(11, 2)')
  p.edit('srv/tax.js', '0.19', '0.2')
  const result = await check(p.dir, loadConfig(p.dir))
  const at = result.violations.flatMap(v => v.problems.map(x => `${x.item} ${x.file}:${x.line}`))
  assert.deepEqual(at, ['cds:my.app.Orders.netAmount db/schema.cds:10', 'marker:tax-calc@srv/tax.js srv/tax.js:2'])
})

test('locations stay relative when the root is reached through a link', async t => {
  const p = await lockedProject(t)
  const link = path.join(os.tmpdir(), `cds-guard-link-${process.pid}-${Date.now()}`)
  fs.symlinkSync(p.dir, link, 'junction')
  t.after(() => fs.unlinkSync(link))
  p.edit('db/schema.cds', 'netAmount : Decimal(9, 2)', 'netAmount : Decimal(11, 2)')
  const result = await check(link, loadConfig(link))
  assert.deepEqual(result.violations.flatMap(v => v.problems.map(x => `${x.file}:${x.line}`)), ['db/schema.cds:10'])
})

function git (dir, ...args) {
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd: dir, stdio: 'pipe' })
}

test('with a base ref, changed items show what changed', async t => {
  const p = await lockedProject(t)
  git(p.dir, 'init', '--quiet')
  git(p.dir, 'add', '-A')
  git(p.dir, 'commit', '--quiet', '-m', 'base')
  p.edit('db/schema.cds', 'netAmount : Decimal(9, 2)', 'netAmount : Decimal(11, 2)')
  p.edit('srv/tax.js', '0.19', '0.2')
  const result = await check(p.dir, loadConfig(p.dir), { base: 'HEAD' })
  const diffs = Object.fromEntries(result.violations.flatMap(v => v.problems.map(x => [x.item, x.diff])))
  assert.ok(diffs['cds:my.app.Orders.netAmount'].includes('-   "precision": 9,'))
  assert.ok(diffs['cds:my.app.Orders.netAmount'].includes('+   "precision": 11,'))
  assert.deepEqual(diffs['marker:tax-calc@srv/tax.js'].filter(l => /^[-+]/.test(l)), ['-   const rate = 0.19', '+   const rate = 0.2'])
  assert.doesNotMatch(result.warnings.join('\n'), /cannot show/)
  assert.equal(execFileSync('git', ['worktree', 'list'], { cwd: p.dir, encoding: 'utf8' }).trim().split('\n').length, 1, 'temporary worktree is removed')
})

test('an unknown base ref only adds a warning', async t => {
  const p = await lockedProject(t)
  git(p.dir, 'init', '--quiet')
  p.edit('srv/tax.js', '0.19', '0.2')
  const result = await check(p.dir, loadConfig(p.dir), { base: 'no-such-ref' })
  assert.equal(result.ok, false)
  assert.match(result.warnings.join('\n'), /cannot show what changed: cannot find base "no-such-ref"/)
})

test('an outdated CODEOWNERS block fails the check', async t => {
  const p = await lockedProject(t)
  const { block } = require('../src/codeowners')
  const config = loadConfig(p.dir)
  p.write('.github/CODEOWNERS', '* @org/everyone\n\n' + block(config, 'github'))
  assert.equal((await check(p.dir, config)).ok, true)
  p.edit('.guard/protected.yml', 'approvers: [ bob@example.com ]', 'approvers: [ carol@example.com ]')
  const result = await check(p.dir, loadConfig(p.dir))
  assert.equal(result.ok, false)
  assert.deepEqual(result.owners.map(o => `${o.file}:${o.line}`), ['.github/CODEOWNERS:3'])
  assert.match(result.owners[0].fix, /^Run "npx @cbs-consulting\/cds-guard codeowners --write/)
  assert.match(formatText(result), /^cds-guard: protected items match their lock files, but/m)
})

function gitProject (p) {
  git(p.dir, 'init', '--quiet')
  git(p.dir, 'add', '-A')
  git(p.dir, 'commit', '--quiet', '-m', 'base')
}

test('the base diff finds npm packages the model uses', async t => {
  const p = project(t)
  p.write('.gitignore', 'node_modules/\n')
  p.write('node_modules/reuse/package.json', '{ "name": "reuse", "version": "1.0.0" }')
  p.write('node_modules/reuse/index.cds', 'aspect Tagged { tag : String(10); }\n')
  p.write('packages/shared/package.json', '{ "name": "@my/shared", "version": "1.0.0" }')
  p.write('packages/shared/index.cds', 'type Amount : Decimal(9, 2);\n')
  fs.mkdirSync(path.join(p.dir, 'node_modules/@my'))
  fs.symlinkSync(path.join(p.dir, 'packages/shared'), path.join(p.dir, 'node_modules/@my/shared'), 'junction')
  p.write('srv/extra.cds', "using { Tagged } from 'reuse';\nusing { Amount } from '@my/shared';\nentity my.app.Extra : Tagged { key ID : UUID; total : Amount; }\n")
  p.edit('.guard/protected.yml', 'my.app.Prices,', 'my.app.Prices, my.app.Extra,')
  assert.deepEqual((await lock(p.dir, loadConfig(p.dir))).problems, [])
  gitProject(p)
  p.edit('packages/shared/index.cds', 'Decimal(9, 2)', 'Decimal(11, 2)')
  p.edit('srv/extra.cds', 'key ID : UUID;', 'key ID : UUID; more : Integer;')
  const result = await check(p.dir, loadConfig(p.dir), { base: 'HEAD' })
  assert.doesNotMatch(result.warnings.join('\n'), /cannot show/)
  const diff = result.violations[0].problems.find(x => x.item === 'cds:my.app.Extra').diff
  assert.ok(diff.some(l => /^\+.*"more"/.test(l)), diff.join('\n'))
  assert.ok(diff.includes('-       "precision": 9,'), 'the workspace package comes from the base too')
  assert.ok(fs.existsSync(path.join(p.dir, 'node_modules/reuse/index.cds')), 'the real packages stay')
  assert.ok(fs.existsSync(path.join(p.dir, 'packages/shared/index.cds')))
})

test('a rule that cannot be read at the base does not hide the diffs of others', async t => {
  const p = project(t)
  const schema = p.read('db/schema.cds')
  await lock(p.dir, loadConfig(p.dir))
  p.write('db/schema.cds', 'entity broken {{{\n')
  gitProject(p)
  p.write('db/schema.cds', schema.replace('Decimal(9, 2)', 'Decimal(11, 2)'))
  p.edit('srv/tax.js', '0.19', '0.2')
  const result = await check(p.dir, loadConfig(p.dir), { base: 'HEAD' })
  assert.match(result.warnings.join('\n'), /^rule "pricing-model": cannot show what changed: /m)
  assert.ok(result.violations.find(v => v.rule === 'tax-formula').problems[0].diff)
})

test('--base leaves a full clone, other worktrees and cds.root alone', async t => {
  const p = await lockedProject(t)
  gitProject(p)
  git(p.dir, 'branch', '-M', 'main')
  git(p.dir, 'commit', '--quiet', '--allow-empty', '-m', 'second')
  git(p.dir, 'checkout', '--quiet', '-b', 'target')
  git(p.dir, 'commit', '--quiet', '--allow-empty', '-m', 'third')
  git(p.dir, 'commit', '--quiet', '--allow-empty', '-m', 'fourth')
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-guard-clone-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const clone = path.join(temp, 'clone')
  git(p.dir, 'clone', '--quiet', '--single-branch', '--branch', 'main', pathToFileURL(p.dir).href, clone)
  git(clone, 'worktree', 'add', '--quiet', '--detach', path.join(temp, 'other'))
  fs.rmSync(path.join(temp, 'other'), { recursive: true })
  const show = (...args) => execFileSync('git', args, { cwd: clone, encoding: 'utf8' }).trim()
  const before = show('worktree', 'list')
  const file = path.join(clone, 'db/schema.cds')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Decimal(9, 2)', 'Decimal(11, 2)'))
  const cds = require('@sap/cds')
  const root = cds.root
  const result = await check(clone, loadConfig(clone), { base: 'target' })
  assert.ok(result.violations[0].problems[0].diff, result.warnings.join('\n'))
  assert.equal(show('rev-parse', '--is-shallow-repository'), 'false')
  assert.equal(show('worktree', 'list'), before)
  assert.equal(cds.root, root)
})

test('changed content cannot act as a CI command or break the reports', async t => {
  const p = await lockedProject(t)
  gitProject(p)
  p.edit('srv/tax.js', 'const rate = 0.19', '::add-mask::x\n##vso[task.complete]\n##[error]\u001b[2J\n  const rate = 0.2')
  p.edit('srv/tax.js', '  return', '  ::set-env::\n  return')
  const result = await check(p.dir, loadConfig(p.dir), { base: 'HEAD' })
  const text = formatText(result)
  assert.match(text, /add-mask/)
  assert.doesNotMatch(text, /^\s*::/m)
  assert.doesNotMatch(text, /##(vso)?\[/)
  assert.doesNotMatch(text, /\u001b/)
  assert.doesNotMatch(formatJunit(result), /\u001b|##(vso)?\[/)
  assert.doesNotMatch(formatJson(result), /##(vso)?\[/)
  assert.deepEqual(JSON.parse(formatJson(result)), JSON.parse(JSON.stringify(result)))
})
