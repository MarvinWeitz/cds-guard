'use strict'
// Runs the steps of a CI template in the current folder, with cds-guard from a packed tarball.
// Usage: node run-template.js azure|bitbucket|gitlab TARBALL
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const YAML = require('yaml')

const CI = path.join(__dirname, '..', '..', 'ci')
const [platform, tarball] = process.argv.slice(2)
const version = `file:${path.resolve(tarball)}`
const read = file => YAML.parse(fs.readFileSync(path.join(CI, file), 'utf8'))

function run (script, { env = {}, cwd = '.' } = {}) {
  const { status } = spawnSync('bash', ['-ec', script], { cwd, env: { ...process.env, ...env }, stdio: 'inherit' })
  if (status !== 0) process.exit(status ?? 2)
}

const platforms = {
  azure () {
    const { parameters, steps } = read('azure-pipelines/cds-guard.yml')
    const values = { ...Object.fromEntries(parameters.map(p => [p.name, p.default])), version }
    const fill = text => text.replace(/\$\{\{ parameters\.(\w+) \}\}/g, (_, name) => values[name])
    const agent = { AGENT_TEMPDIRECTORY: fs.mkdtempSync(path.join(os.tmpdir(), 'agent-')), SYSTEM_PULLREQUEST_TARGETBRANCH: 'refs/heads/main' }
    for (const step of steps.filter(s => s.bash)) {
      const env = Object.fromEntries(Object.entries(step.env || {}).map(([k, v]) => [k, fill(v)]))
      run(fill(step.bash), { env: { ...agent, ...env }, cwd: fill(step.workingDirectory || '.') })
    }
  },
  bitbucket () {
    const { script } = read('bitbucket/bitbucket-pipelines.yml').pipelines['pull-requests']['**'][0].step
    const text = script.join('\n').replace(/(@cbs-consulting\/cds-guard)@[\d.]+/, `$1@${version}`)
    run(text, { env: { BITBUCKET_PR_DESTINATION_BRANCH: 'main' } })
  },
  gitlab () {
    const { script } = read('gitlab/cds-guard.gitlab-ci.yml')['cds-guard']
    run(script.join('\n'), { env: { CDS_GUARD_VERSION: version, CI_MERGE_REQUEST_DIFF_BASE_SHA: 'main' } })
  }
}

platforms[platform]()
