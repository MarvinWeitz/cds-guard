'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { version } = require('../package.json')

// Each release's docs and CI templates run exactly that release. Raise them with package.json.
const REFERENCES = {
  'README.md': /uses: cbs-consulting\/cds-guard@v(\S+)/g,
  'ci/azure-pipelines/cds-guard.yml': /name: version\s+type: string\s+default: "(.+)"/g,
  'ci/bitbucket/bitbucket-pipelines.yml': /@cbs-consulting\/cds-guard@(\S+)/g,
  'ci/gitlab/cds-guard.gitlab-ci.yml': /(?:cds-guard\/v|CDS_GUARD_VERSION: ")([\d.]+)/g
}

for (const [file, pattern] of Object.entries(REFERENCES)) {
  test(`${file} names the current version`, () => {
    const found = [...fs.readFileSync(path.join(__dirname, '..', file), 'utf8').matchAll(pattern)].map(m => m[1])
    assert.ok(found.length, 'no version found')
    for (const v of found) assert.equal(v, version)
  })
}

test('no document runs the unscoped npm package', () => {
  const root = path.join(__dirname, '..')
  const docs = ['README.md', 'CONTRIBUTING.md', 'examples/README.md', 'skills/cds-guard/SKILL.md', '.github/ISSUE_TEMPLATE/bug_report.yml', ...Object.keys(REFERENCES)]
  for (const file of docs) assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /npx (--yes )?cds-guard/, file)
})
