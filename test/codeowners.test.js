'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { project, run } = require('./helpers')
const { loadConfig } = require('../src/config')
const { block, verify } = require('../src/codeowners')
const { matches } = require('../src/ownersfile')

const write = (p, ...args) => run(['codeowners', '--root', p.dir, '--write', ...args])
const owners = p => verify(p.dir, loadConfig(p.dir))
const details = p => owners(p).problems.map(x => `${x.file}:${x.line || ''} ${x.detail}`)
const exists = (p, f) => fs.existsSync(path.join(p.dir, f))

/** The fixture moved to apps/shop of a Git repository. */
function subproject (t) {
  const p = project(t)
  const sub = path.join(p.dir, 'apps', 'shop')
  fs.mkdirSync(sub, { recursive: true })
  for (const f of fs.readdirSync(p.dir)) if (f !== 'apps') fs.renameSync(path.join(p.dir, f), path.join(sub, f))
  fs.mkdirSync(path.join(p.dir, '.git'))
  return { ...p, sub }
}

test('the block goes into the file the platform already reads', async t => {
  const cases = [['github', 'CODEOWNERS'], ['github', 'docs/CODEOWNERS'], ['gitlab', '.gitlab/CODEOWNERS'], ['gitlab', 'docs/CODEOWNERS']]
  for (const [platform, file] of cases) {
    const p = project(t)
    p.write(file, '* @org/everyone\n')
    const r = await write(p, '--platform', platform)
    assert.equal(r.code, 0)
    assert.equal(r.out, `updated ${file}`)
    assert.match(p.read(file), /^\* @org\/everyone\n\n# BEGIN cds-guard/)
    assert.deepEqual(owners(p).problems, [])
  }
})

test('writing refuses to switch off an existing file and warns about ignored ones', async t => {
  const p = project(t)
  p.write('CODEOWNERS', '* @org/everyone\n')
  const refused = await write(p, '.github/CODEOWNERS')
  assert.equal(refused.code, 2)
  assert.match(refused.err, /would switch off CODEOWNERS/)
  assert.equal(exists(p, '.github/CODEOWNERS'), false)
  p.write('docs/CODEOWNERS', '* @org/docs\n')
  assert.match((await write(p)).err, /GitHub reads only CODEOWNERS and ignores docs\/CODEOWNERS/)
  assert.match((await write(p, 'other/CODEOWNERS')).err, /GitHub doesn't read other\/CODEOWNERS/)
})

test('a file with higher priority than the one with the block fails', async t => {
  const p = project(t)
  p.write('CODEOWNERS', '* @org/everyone\n')
  await write(p)
  p.write('.github/CODEOWNERS', '* @someone\n')
  assert.deepEqual(details(p), ["CODEOWNERS: GitHub reads .github/CODEOWNERS instead of this file, so the approvers here don't apply"])
  await write(p)
  assert.deepEqual(owners(p).problems, [])
  assert.match(owners(p).warnings.join(), /ignores the generated block in CODEOWNERS/)
})

test('a later line that gives the guard other owners fails, and writing moves the block', async t => {
  const p = project(t)
  await write(p)
  const good = p.read('.github/CODEOWNERS')
  const last = good.split('\n').length
  for (const line of ['* @someone', '/.guard/ @someone', '*.lock @someone', '.guard/locks/tax-formula.lock', '/.github/ @someone', '.github/workflows/*.yml @someone # comment']) {
    p.write('.github/CODEOWNERS', `${good}${line}\n`)
    assert.equal(details(p).length, 1, line)
    assert.match(details(p)[0], new RegExp(`^\\.github/CODEOWNERS:${last} line ${last} \\(`), line)
  }
  for (const line of ['*.js @someone', '/app/ @someone', '/.guard/* @org/leads', '# * @someone', '/.github/workflows/other.yml @someone', '!/.guard/ @someone']) {
    p.write('.github/CODEOWNERS', `${good}${line}\n`)
    assert.deepEqual(details(p), [], line)
  }
  p.write('.github/CODEOWNERS', `${good}* @someone\n`)
  assert.match((await write(p)).out, /moved the block to the end/)
  assert.equal(p.read('.github/CODEOWNERS'), `* @someone\n\n${good}`)
  assert.deepEqual(details(p), [])
})

test('GitLab sections: only lines of the cds-guard section override', async t => {
  const p = project(t)
  await write(p, '--platform', 'gitlab')
  const good = p.read('CODEOWNERS')
  p.write('CODEOWNERS', `${good}\n[Docs]\n* @someone\n`)
  assert.deepEqual(details(p), [])
  p.write('CODEOWNERS', `${good}* @someone\n`)
  assert.equal(details(p).length, 1)
  p.write('CODEOWNERS', `${good}\n[Docs]\n* @docs\n\n[CDS-Guard] @someone\n/.guard/locks/\n`)
  assert.equal(details(p).length, 1)
  p.write('CODEOWNERS', `[cds-guard]\n!/.guard/locks/\n\n${good}`)
  assert.equal(details(p).length, 1)
  assert.equal(owners(p).problems[0].fix, 'Remove line 2.')
  assert.equal((await write(p, '--platform', 'gitlab')).code, 1, 'writing cannot fix an exclusion')
})

test('a damaged or duplicated block is repaired and other lines stay', async t => {
  const p = project(t)
  await write(p)
  const good = p.read('.github/CODEOWNERS')
  const noEnd = good.replace('# END cds-guard\n', '')
  for (const [name, text] of [
    ['no end', `* @a\n\n${noEnd}`],
    ['no end, lines after it', `* @a\n\n${noEnd}/docs/ @b\n`],
    ['no end and a second block', `* @a\n\n${noEnd}\n/docs/ @b\n\n${good}`],
    ['two blocks', `${good}\n* @a\n/docs/ @b\n\n${good}`],
    ['no begin', `* @a\n${good.replace(/^# BEGIN.*\n/, '')}`]
  ]) {
    p.write('.github/CODEOWNERS', text)
    if (name !== 'no begin') assert.equal(details(p).length, 1, name)
    assert.equal((await write(p)).code, 0, name)
    const fixed = p.read('.github/CODEOWNERS')
    assert.equal(fixed.split('# BEGIN cds-guard').length, 2, name)
    assert.equal(fixed.split('# END cds-guard').length, 2, name)
    assert.match(fixed, /^\* @a$/m, name)
    if (text.includes('/docs/')) assert.match(fixed, /^\/docs\/ @b$/m, name)
    assert.deepEqual(details(p), [], name)
  }
})

test('CRLF files keep their line endings', async t => {
  const p = project(t)
  p.write('.github/CODEOWNERS', '* @a\r\n')
  await write(p)
  assert.doesNotMatch(p.read('.github/CODEOWNERS'), /[^\r]\n/)
  assert.deepEqual(details(p), [])
})

test('a block and script of version 0.1.1 only give a warning', async t => {
  const p = project(t)
  const old = block(loadConfig(p.dir), 'github').replace('/.github/CODEOWNERS @org/leads\n', '')
  p.write('.github/CODEOWNERS', old)
  await run(['codeowners', '--root', p.dir, '--platform', 'azure', '--write'])
  p.write('.guard/azure-policies.sh', p.read('.guard/azure-policies.sh').replace(/^OLD=.*\n/m, '').replace(/^for id.*\n/m, '').replace(/ --output none/g, ''))
  assert.deepEqual(details(p), [])
  assert.equal(owners(p).warnings.filter(w => /written by another version/.test(w)).length, 2)
  p.write('.github/CODEOWNERS', old.replace('bob@', 'eve@'))
  assert.equal(details(p).length, 1, 'wrong approvers still fail')
  const lines = block(loadConfig(p.dir), 'github').trimEnd().split('\n')
  p.write('.github/CODEOWNERS', [lines[0], ...lines.slice(2, -1), lines[1], lines.at(-1), ''].join('\n'))
  assert.equal(details(p).length, 1, 'another order gives other owners')
})

test('with --root on a subfolder, paths and the file start at the Git root', async t => {
  const p = subproject(t)
  p.edit('apps/shop/.guard/protected.yml', 'guardPaths: [ .github/workflows/cds-guard.yml ]', 'guardPaths: [ /.github/workflows/cds-guard.yml, package.json ]')
  const r = await run(['codeowners', '--root', p.sub, '--write'])
  assert.equal(r.out, 'updated .github/CODEOWNERS', r.err)
  const file = p.read('.github/CODEOWNERS')
  assert.match(file, /^# BEGIN cds-guard for apps\/shop \(/)
  for (const line of ['/apps/shop/.guard/ @org/leads', '/.github/workflows/cds-guard.yml @org/leads', '/apps/shop/package.json @org/leads', '/.github/CODEOWNERS @org/leads', '/apps/shop/.guard/locks/tax-formula.lock bob@example.com', '# END cds-guard for apps/shop']) {
    assert.ok(file.split('\n').includes(line), line)
  }
  assert.equal((await run(['codeowners', '--root', p.sub, '--check'])).code, 0)
  p.write('.github/workflows/cds-guard.yml', '')
  p.edit('apps/shop/.guard/protected.yml', '/.github/workflows', '.github/workflows')
  assert.match(owners({ dir: p.sub }).warnings.join(), /Write "\/\.github\/workflows\/cds-guard\.yml" for the file at the Git root/)
  const az = (await run(['codeowners', '--root', p.sub, '--platform', 'azure'])).out
  assert.match(az, /--path-filter '\/apps\/shop\/\.guard\/\*;!\/apps\/shop\/\.guard\/locks\/\*'/)
  assert.match(az, /--path-filter '\/apps\/shop\/\.guard\/locks\/tax-formula\.lock'/)
  assert.match(az, /starts_with\(settings\.message, 'cds-guard apps\/shop:'\)/)
})

test('two guards in one repository share a CODEOWNERS file', async t => {
  const p = subproject(t)
  p.write('.guard/protected.yml', 'version: 1\nguardOwners: [ "@org/top" ]\nrules:\n  - { id: docs, paths: [ "README.md" ] }\n')
  for (let i = 0; i < 2; i++) for (const dir of [p.dir, p.sub]) assert.equal((await run(['codeowners', '--root', dir, '--write'])).code, 0)
  const file = p.read('.github/CODEOWNERS')
  assert.equal(file.split('# BEGIN cds-guard').length, 3)
  for (const dir of [p.dir, p.sub]) assert.deepEqual(verify(dir, loadConfig(dir)).problems, [])
})

test('a block below the Git root is reported as unread', async t => {
  const p = subproject(t)
  p.write('apps/shop/.github/CODEOWNERS', block(loadConfig(p.sub), 'github'))
  assert.match(verify(p.sub, loadConfig(p.sub)).warnings.join(), /no platform reads apps\/shop\/\.github\/CODEOWNERS/)
})

test('approver names CODEOWNERS cannot hold are refused', async t => {
  const p = project(t)
  await write(p)
  p.edit('.guard/protected.yml', 'approvers: [ bob@example.com ]', "approvers: [ '[Shop]\\Finance Team' ]")
  const r = await write(p)
  assert.equal(r.code, 2)
  assert.match(r.err, /approver "\[Shop\]\\Finance Team" can't be used in CODEOWNERS/)
  assert.match(details(p)[0], /can't be used in CODEOWNERS/)
  assert.equal((await run(['codeowners', '--root', p.dir, '--platform', 'azure'])).code, 0)
})

test('spaces in guard paths are escaped', async t => {
  const p = project(t)
  p.edit('.guard/protected.yml', '.github/workflows/cds-guard.yml', 'ci files/guard.yml')
  await write(p)
  assert.match(p.read('.github/CODEOWNERS'), /^\/ci\\ files\/guard\.yml @org\/leads$/m)
  assert.deepEqual(details(p), [])
})

test('CODEOWNERS patterns match like on each platform', () => {
  const yes = [['*', '/a/b.js'], ['*.js', '/a/b.js'], ['/a/', '/a/b/c.js'], ['a/', '/x/a/b.js'], ['/a', '/a/b.js'], ['/a/*', '/a/b.js'], ['a/b', '/a/b/c'], ['**/b', '/a/b'], ['/a/**', '/a/b/c'], ['/a\\ b/', '/a b/c'], ['/?/b.js', '/a/b.js']]
  const no = [['*.js', '/a/b.jsx'], ['/a/', '/b/a/c'], ['/a/*', '/a/b/c.js'], ['a/b', '/x/a/b'], ['/a/', '/a'], ['/a.b', '/axb']]
  for (const [pattern, file] of yes) assert.equal(matches(pattern, file, 'github'), true, `${pattern} ${file}`)
  for (const [pattern, file] of no) assert.equal(matches(pattern, file, 'github'), false, `${pattern} ${file}`)
  assert.equal(matches('/a', '/a/b.js', 'gitlab'), false)
  assert.equal(matches('a/b', '/x/a/b', 'gitlab'), true)
  assert.equal(matches('*', '/x/a/b', 'gitlab'), true)
  assert.equal(matches('/[ab]/', '/a/b', 'gitlab'), true)
})
