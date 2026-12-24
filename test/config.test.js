'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { project } = require('./helpers')
const { loadConfig } = require('../src/config')
const { lock } = require('../src/lock')
const { check } = require('../src/check')

function load (t, yaml) {
  const p = project(t)
  p.write('.guard/protected.yml', `version: 1\n${yaml}`)
  return loadConfig(p.dir)
}
const rule = text => `rules:\n  - id: a\n    paths: [ x ]\n    ${text}\n`

test('unknown keys are rejected by name', t => {
  assert.throws(() => load(t, 'guardOwner: [ "@org/leads" ]\n'), /protected\.yml: unknown key "guardOwner" \(known keys: .*guardOwners/)
  assert.throws(() => load(t, 'cds:\n  models: [ db ]\n'), /protected\.yml: cds: unknown key "models"/)
  assert.throws(() => load(t, rule('approver: [ alice ]')), /rule "a": unknown key "approver" \(known keys: .*approvers/)
  assert.throws(() => load(t, rule('json: [ { file: a.json, pointers: [ /a ], pointer: /b } ]')), /rule "a": json\[0\]: unknown key "pointer"/)
})

test('values of the wrong kind are rejected', t => {
  assert.throws(() => load(t, rule('approvers: alice')), /rule "a": "approvers" must be a list/)
  assert.throws(() => load(t, rule('approvers: [ { name: alice } ]')), /rule "a": "approvers" entry 1 must be text/)
  assert.throws(() => load(t, rule('approvers:\n      -')), /"approvers" entry 1 must be text/)
  assert.throws(() => load(t, rule('ignoreAnnotations: "false"')), /must be true or false/)
  assert.throws(() => load(t, rule('marker: m\n    markers: [ n ]')), /use "markers" or "marker", not both/)
})

test('rule ids that differ only in case are rejected', t => {
  assert.throws(() => load(t, 'rules:\n  - { id: Pricing, paths: [ x ] }\n  - { id: pricing, paths: [ y ] }\n'), /"Pricing" and "pricing" differ only in upper and lower case/)
})

test('a numeric rule id works like any other', async t => {
  const p = project(t)
  p.write('.guard/protected.yml', 'version: 1\nrules:\n  - id: 2026\n    paths: [ srv/tax.js ]\n')
  const config = loadConfig(p.dir)
  assert.equal(config.rules[0].id, '2026')
  assert.equal((await lock(p.dir, config, { rules: ['2026'] })).written.length, 1)
  assert.equal((await check(p.dir, config)).ok, true)
})
