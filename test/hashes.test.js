'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { project, FIXTURES } = require('./helpers')
const { loadConfig } = require('../src/config')
const { lock } = require('../src/lock')
const { ruleScopeHash } = require('../src/collect')

/** Files Git would not store byte for byte, or that an editor would convert. */
const BINARY = {
  'app/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x00, 0xff, 0xfe]),
  'app/i18n.properties': Buffer.from('title=\xdcbersicht\r\n', 'latin1'),
  'srv/latin1.properties': Buffer.from('# @protected-begin latin1\r\nname=Gr\xfc\xdfe\r\n# @protected-end\r\n', 'latin1')
}

// Users have these hashes in their lock files. If this test fails, every lock file with such an item
// fails too. When that is intended, write the expected files again and say so in the changelog:
//   UPDATE_HASHES=1 node --test test/hashes.test.js
test('hashes stay the same between releases and @sap/cds versions', async t => {
  const p = project(t, 'hashes')
  for (const [file, data] of Object.entries(BINARY)) p.write(file, data)
  const { written, problems } = await lock(p.dir, loadConfig(p.dir))
  assert.deepEqual(problems, [])
  for (const { rule, file } of written) {
    const { scope, items } = JSON.parse(p.read(file))
    const expected = path.join(FIXTURES, 'hashes', file)
    if (process.env.UPDATE_HASHES) fs.writeFileSync(expected, JSON.stringify({ rule, scope, items }, null, 2) + '\n')
    assert.deepEqual({ rule, scope, items }, JSON.parse(fs.readFileSync(expected, 'utf8')))
  }
})

test('a new rule option does not change the scope hash of rules that do not use it', t => {
  const p = project(t)
  const config = loadConfig(p.dir)
  for (const rule of config.rules) {
    assert.equal(ruleScopeHash({ ...rule, someNewOption: [] }, p.dir, config), ruleScopeHash(rule, p.dir, config))
  }
})
