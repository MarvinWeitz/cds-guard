'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { project, run } = require('./helpers')
const { parseMarkers } = require('../src/markers')
const { getPointer } = require('../src/files')

test('exit codes: 0 ok, 1 changed, 2 config error', async t => {
  const p = project(t)
  assert.equal((await run(['lock', '--root', p.dir])).code, 0)
  assert.equal((await run(['check', '--root', p.dir])).code, 0)
  p.edit('srv/tax.js', '0.19', '0.2')
  const r = await run(['check', '--root', p.dir])
  assert.equal(r.code, 1)
  assert.match(r.err, /npx @cbs-consulting\/cds-guard lock --rule tax-formula/)
  assert.match(r.err, /bob@example.com/)
  assert.equal((await run(['check', '--root', path.join(p.dir, 'nope')])).code, 2)
  assert.equal((await run(['bogus'])).code, 2)
})

test('check --format json and junit', async t => {
  const p = project(t)
  await run(['lock', '--root', p.dir])
  p.edit('srv/tax.js', '0.19', '0.2')
  const json = JSON.parse((await run(['check', '--root', p.dir, '--format', 'json'])).out)
  assert.equal(json.ok, false)
  assert.equal(json.violations[0].rule, 'tax-formula')
  const junit = (await run(['check', '--root', p.dir, '--format', 'junit'])).out
  assert.match(junit, /<testsuite name="cds-guard" tests="3" failures="1">/)
  assert.match(junit, /<testcase classname="cds-guard" name="pricing-model"\/>/, 'passing rules are listed too')
  const file = path.join(p.dir, 'out', 'guard.xml')
  const text = await run(['check', '--root', p.dir, '--junit', file])
  assert.match(text.err, /tax-formula/)
  assert.match(fs.readFileSync(file, 'utf8'), /failures="1"/)
})

test('a command rejects what it would ignore', async t => {
  const p = project(t)
  const usage = async (args, message) => {
    const r = await run([...args, '--root', p.dir])
    assert.equal(r.code, 2, args.join(' '))
    assert.match(r.err, message)
  }
  await usage(['lock', 'tax-formula'], /"lock" takes no argument "tax-formula"\. To lock one rule: lock --rule tax-formula/)
  await usage(['lock', '--check'], /"lock" has no option --check/)
  await usage(['check', '--rule', 'tax-formula'], /"check" has no option --rule/)
  await usage(['list', '--format', 'json'], /"list" has no option --format/)
  await usage(['codeowners', '--check', '--write'], /can't be combined/)
  await usage(['codeowners', '--branch', 'develop'], /only works with --platform azure/)
  await usage(['toString'], /unknown command/)
  assert.equal(fs.existsSync(path.join(p.dir, '.guard', 'locks')), false, 'nothing was locked')
})

test('list exits with 2 when an item cannot be found', async t => {
  const p = project(t)
  assert.equal((await run(['list', '--root', p.dir])).code, 0)
  p.edit('.guard/protected.yml', 'my.app.Prices,', 'my.app.Nope,')
  const r = await run(['list', '--root', p.dir])
  assert.equal(r.code, 2)
  assert.match(r.out, /cds:my\.app\.Nope {2}!! /)
})

test('init creates a config that loads once rules are added', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-guard-init-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.equal((await run(['init', '--root', dir])).code, 0)
  assert.ok(fs.existsSync(path.join(dir, '.guard', 'locks')))
  assert.match((await run(['init', '--root', dir])).out, /already exists/)
  assert.equal((await run(['check', '--root', dir])).code, 0, 'no rules is fine')
})

test('codeowners for GitHub is written once and updated in place', async t => {
  const p = project(t)
  p.write('.github/CODEOWNERS', '* @org/everyone\n')
  await run(['codeowners', '--root', p.dir, '--write'])
  await run(['codeowners', '--root', p.dir, '--write'])
  const file = p.read('.github/CODEOWNERS')
  assert.equal(file.split('# BEGIN cds-guard').length, 2)
  assert.match(file, /^\* @org\/everyone\n/)
  assert.match(file, /^\/\.guard\/ @org\/leads$/m)
  assert.match(file, /^\/\.github\/workflows\/cds-guard\.yml @org\/leads$/m)
  assert.match(file, /^\/\.guard\/locks\/pricing-model\.lock @org\/team-pricing @alice$/m)
  assert.match(file, /^\/\.guard\/locks\/tax-formula\.lock bob@example\.com$/m)
  assert.match(file, /^\/\.guard\/locks\/frozen-ui\.lock @org\/leads$/m)
})

test('codeowners for GitLab uses a section, Azure gets a policy script', async t => {
  const p = project(t)
  assert.match((await run(['codeowners', '--root', p.dir, '--platform', 'gitlab'])).out, /^\[cds-guard\]$/m)
  const az = (await run(['codeowners', '--root', p.dir, '--platform', 'azure', '--branch', 'develop'])).out
  assert.match(az, /BRANCH=\$\{BRANCH:-develop\}/)
  assert.match(az, /--path-filter '\/\.guard\/locks\/tax-formula\.lock' --required-reviewer-ids 'bob@example\.com'/)
  assert.equal((await run(['codeowners', '--root', p.dir, '--platform', 'svn'])).code, 2)
})

test('marker parser reports structure errors', () => {
  const r = parseMarkers('a\n# @protected-begin x\nb\n<!-- @protected-end y -->\n/* @protected-end */')
  assert.equal(r.blocks.length, 1)
  assert.deepEqual(r.errors.map(e => e.line), [4, 5])
})

test('JSON pointer escapes', () => {
  assert.deepEqual(getPointer({ 'a/b': { '~c': 1 } }, '/a~1b/~0c'), { found: true, value: 1 })
  assert.equal(getPointer({ a: 1 }, '/b').found, false)
})

test('check marks findings for GitHub, Azure Pipelines and GitLab', async t => {
  const p = project(t)
  await run(['lock', '--root', p.dir])
  p.edit('srv/tax.js', '0.19', '0.2')
  const cwd = process.cwd()
  const file = path.relative(cwd, path.join(p.dir, 'srv', 'tax.js')).split(path.sep).join('/')
  const gh = await run(['check', '--root', p.dir, '--format', 'github'])
  assert.equal(gh.code, 1)
  assert.ok(gh.out.includes(`::error file=${file.replace(/:/g, '%3A')},line=2,title=cds-guard%3A rule "tax-formula" changed::`))
  const az = await run(['check', '--root', p.dir, '--format', 'azure'])
  assert.ok(az.out.includes(`##vso[task.logissue type=error;sourcepath=${file};linenumber=2]`))
  const report = path.join(p.dir, 'out', 'quality.json')
  await run(['check', '--root', p.dir, '--codequality', report])
  const quality = JSON.parse(fs.readFileSync(report, 'utf8'))
  assert.equal(quality.length, 1)
  assert.deepEqual(quality[0].location, { path: file, lines: { begin: 2 } })
  assert.equal(quality[0].severity, 'blocker')
})

test('lock reports what changed and leaves unchanged lock files alone', async t => {
  const p = project(t)
  await run(['lock', '--root', p.dir])
  const before = fs.statSync(path.join(p.dir, '.guard', 'locks', 'frozen-ui.lock')).mtimeMs
  p.edit('srv/tax.js', '0.19', '0.2')
  const r = await run(['lock', '--root', p.dir])
  assert.match(r.out, /^locked tax-formula: 1 item\(s\) -> \.guard\/locks\/tax-formula\.lock\n {4}changed {7}marker:tax-calc@srv\/tax\.js$/m)
  assert.match(r.out, /^unchanged frozen-ui: 2 item\(s\) in \.guard\/locks\/frozen-ui\.lock$/m)
  assert.equal(fs.statSync(path.join(p.dir, '.guard', 'locks', 'frozen-ui.lock')).mtimeMs, before)
})

test('codeowners --check, and Bitbucket writes .bitbucket/CODEOWNERS', async t => {
  const p = project(t)
  assert.equal((await run(['codeowners', '--root', p.dir, '--check'])).code, 1, 'nothing written yet')
  await run(['codeowners', '--root', p.dir, '--platform', 'bitbucket', '--write'])
  assert.match(p.read('.bitbucket/CODEOWNERS'), /^\/\.bitbucket\/CODEOWNERS @org\/leads$/m)
  assert.equal((await run(['codeowners', '--root', p.dir, '--check'])).code, 0)
  p.edit('.guard/protected.yml', 'approvers: [ bob@example.com ]', 'approvers: [ carol@example.com ]')
  const r = await run(['codeowners', '--root', p.dir, '--check'])
  assert.equal(r.code, 1)
  assert.match(r.err, /^\.bitbucket\/CODEOWNERS: the approvers there don't match protected\.yml/)
})

test('the Azure script replaces the policies of earlier runs', async t => {
  const p = project(t)
  await run(['codeowners', '--root', p.dir, '--platform', 'azure', '--write', '--branch', 'develop'])
  const script = p.read('.guard/azure-policies.sh')
  assert.match(script, /^OLD=\$\(az repos policy list .*starts_with\(settings\.message, 'cds-guard:'\)/m)
  assert.match(script, /^for id in \$OLD; do az repos policy delete --id "\$id" --yes --output none; done$/m)
  assert.equal((await run(['codeowners', '--root', p.dir, '--check'])).code, 0, 'the branch is read back from the script')
})

test('skill prints the agent skill and writes it once', async t => {
  const p = project(t)
  const printed = await run(['skill'])
  assert.equal(printed.code, 0)
  assert.match(printed.out, /^---\nname: cds-guard\n/)
  assert.match((await run(['skill', '--root', p.dir, '--write'])).out, /^created \.claude\/skills\/cds-guard\/SKILL\.md$/)
  assert.equal(p.read('.claude/skills/cds-guard/SKILL.md').trimEnd(), printed.out)
  assert.match((await run(['skill', '--root', p.dir, '--write'])).out, /^unchanged /)
  p.write('.claude/skills/cds-guard/SKILL.md', 'old\n')
  assert.match((await run(['skill', '--root', p.dir, '--write'])).out, /^updated /)
  assert.match((await run(['skill', '--root', p.dir, '--write', '.agents/skills'])).out, /^created \.agents\/skills\/cds-guard\/SKILL\.md$/)
})

test('the agent skill has valid frontmatter and only names real commands', async () => {
  const text = require('../src/skill').content()
  const front = text.match(/^---\n([\s\S]*?)\n---\n/)
  assert.ok(front, 'frontmatter')
  const meta = require('yaml').parse(front[1])
  assert.equal(meta.name, 'cds-guard')
  assert.ok(meta.description.length <= 1024)
  assert.doesNotMatch(meta.description, /[<>]/)
  const help = (await run(['--help'])).out
  const used = [...text.matchAll(/npx @cbs-consulting\/cds-guard (\w+)/g)].map(m => m[1])
  assert.ok(used.length > 3)
  for (const cmd of new Set(used)) assert.match(help, new RegExp(`^  ${cmd}\\b`, 'm'), `unknown command "${cmd}" in SKILL.md`)
})

test('both plugin manifests match the package and point at the skill', () => {
  const pkg = require('../package.json')
  const root = path.join(__dirname, '..')
  for (const file of ['plugin.json', path.join('.claude-plugin', 'plugin.json')]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
    assert.equal(manifest.name, 'cds-guard', file)
    assert.equal(manifest.version, pkg.version, `${file}: raise "version" with package.json`)
    assert.equal(manifest.license, pkg.license, file)
  }
  assert.match(JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8')).$schema, /^https:\/\/agent-plugins\.org\/schemas\/1\.\d+\.\d+\/plugin\.schema\.json$/)
  assert.ok(fs.existsSync(path.join(root, 'skills', 'cds-guard', 'SKILL.md')))
})
