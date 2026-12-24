'use strict'
const path = require('node:path')
const crypto = require('node:crypto')
const { collectRule, ruleScopeHash, newRun } = require('./collect')
const { unusedMarkers } = require('./markers')
const { readLock, listLockIds, cdsVersionFor, LOCK_DIR, TOOL_VERSION } = require('./lock')
const { GUARD_DIR, CONFIG_FILE } = require('./config')
const codeowners = require('./codeowners')
const { withBase } = require('./base')
const { diffLines } = require('./diff')
const { gitRoot, command } = require('./repo')

const CONFIG = `${GUARD_DIR}/${CONFIG_FILE}`

/**
 * Compare the working tree against the lock files.
 * Returns { ok, rules: [id], violations: [{rule, approvers, fix, problems: [{item, kind, detail, file, line, diff}]}],
 * owners: [{file, line, detail, fix}], warnings: [] }. Files in `owners` are relative to the Git root.
 * With `base` (a git ref), changed items also get `diff`: their content at base against now.
 */
async function check (root, config, { base } = {}) {
  newRun()
  const violations = []
  const warnings = []
  const current = {}
  const otherTool = {}
  for (const rule of config.rules) {
    const problems = []
    const lockFile = `${LOCK_DIR}/${rule.id}.lock`
    const lockData = readLock(root, rule.id)
    const items = await collectRule(rule, root, config)
    current[rule.id] = items
    const at = key => {
      const v = items[key] || {}
      return v.file ? { file: v.file, ...(v.line ? { line: v.line } : {}) } : { file: CONFIG }
    }
    if (!lockData) {
      problems.push({ item: lockFile, kind: 'unlocked', detail: 'rule has no lock file yet', file: CONFIG })
    } else if (lockData.corrupt) {
      problems.push({ item: lockFile, kind: 'corrupt', detail: lockData.corrupt, file: lockFile })
    } else {
      if (lockData.scope !== ruleScopeHash(rule, root, config)) problems.push({ item: '(rule definition)', kind: 'scope-changed', detail: 'what this rule protects was changed in protected.yml', file: CONFIG })
      const locked = lockData.items || {}
      for (const [key, v] of Object.entries(items)) {
        if (v.missing) problems.push({ item: key, kind: 'missing', detail: v.missing, ...at(key) })
        else if (!(key in locked)) problems.push({ item: key, kind: 'added', detail: 'new protected item, not in lock', ...at(key) })
        else if (locked[key] !== v.hash) problems.push({ item: key, kind: 'changed', detail: v.line && key.startsWith('marker:') ? `block starting at line ${v.line} changed` : 'content changed', ...at(key) })
      }
      for (const key of Object.keys(locked)) {
        if (!(key in items)) problems.push({ item: key, kind: 'removed', detail: 'locked item no longer exists', file: lockFile })
      }
      if (lockData.tool && lockData.tool !== TOOL_VERSION && problems.some(p => p.kind !== 'missing')) (otherTool[lockData.tool] ??= []).push(rule.id)
      const cdsNow = await cdsVersionFor(rule, config)
      if (lockData.cds && cdsNow && lockData.cds !== cdsNow) {
        warnings.push(`rule "${rule.id}": locked with @sap/cds ${lockData.cds}, now ${cdsNow}. If only CDS items changed, the upgrade may be the cause.`)
      }
    }
    if (problems.length) {
      const who = rule.approvers.length ? rule.approvers.join(', ') : 'the guard owners'
      const fix = `If this change is intended: run "${command(`lock --rule ${rule.id}`, root)}", commit the lock file and get approval from ${who}.`
      violations.push({ rule: rule.id, description: rule.description, approvers: rule.approvers, fix, problems })
    }
  }
  for (const [tool, ids] of Object.entries(otherTool)) {
    warnings.push(`rule ${ids.map(id => `"${id}"`).join(', ')}: locked with cds-guard ${tool}, now ${TOOL_VERSION}. If nobody changed these items, the upgrade is the cause: see the changelog and lock again.`)
  }
  const known = new Set(config.rules.map(r => r.id))
  for (const id of listLockIds(root)) {
    if (known.has(id)) continue
    // Deleting the lock file needs the rule's approvers, so a rule can't disappear without them.
    const file = `${LOCK_DIR}/${id}.lock`
    violations.push({
      rule: id,
      description: '',
      approvers: [],
      fix: `If the rule was removed or renamed on purpose: delete ${file}, commit that and get approval from the rule's former approvers.`,
      problems: [{ item: file, kind: 'orphan', detail: 'this rule is no longer in protected.yml, but its lock file is still there', file }]
    })
  }
  for (const m of unusedMarkers(root, config)) warnings.push(`${m.file}:${m.line}: ${m.message}`)

  const approvers = codeowners.verify(root, config)
  const owners = approvers.problems
  warnings.push(...approvalGaps(root, config, approvers), ...approvers.warnings)

  if (base && violations.some(v => v.problems.some(p => p.kind === 'changed'))) {
    try { warnings.push(...await addDiffs(root, config, base, violations, current)) } catch (e) { warnings.push(`cannot show what changed: ${e.message}`) }
  }
  return { ok: violations.length === 0 && owners.length === 0, rules: config.rules.map(r => r.id), violations, owners, warnings }
}

/** What lets a change through without anyone's approval. */
function approvalGaps (root, config, { files }) {
  const { rules, guardOwners } = config
  if (!rules.length) return [`${CONFIG} has no rules, so nothing is protected.`]
  const gaps = []
  if (!guardOwners.length) gaps.push(`"guardOwners" is empty in ${CONFIG}: rules and approvers can be changed without approval.`)
  const open = guardOwners.length ? [] : rules.filter(r => !r.approvers.length)
  if (open.length) gaps.push(`no approvers for rule ${open.map(r => `"${r.id}"`).join(', ')}: its lock file can be changed without approval. Set "approvers" or "guardOwners".`)
  if (!files.length) gaps.push(`no generated approver file found: lock files can be changed without approval. Run "${command('codeowners --write', root)}" (add --platform for GitLab, Bitbucket or Azure DevOps).`)
  return gaps
}

/** The first lines of an error message, on one line. */
function brief (e) { return String(e.message).split('\n').map(l => l.trim()).filter(Boolean).slice(0, 3).join(' ') }

/** Collect the rules with changed items again at `base` and attach the differences. Returns warnings. */
async function addDiffs (root, config, base, violations, current) {
  const warnings = []
  newRun()
  try {
    await withBase(root, base, async dir => {
      const baseConfig = { ...config, cdsRoot: path.join(dir, path.relative(root, config.cdsRoot)), cdsFrom: config.cdsRoot }
      for (const v of violations) {
        const changed = v.problems.filter(p => p.kind === 'changed')
        if (!changed.length) continue
        let before
        try { before = await collectRule(config.rules.find(r => r.id === v.rule), dir, baseConfig) } catch (e) {
          warnings.push(`rule "${v.rule}": cannot show what changed: ${brief(e)}`)
          continue
        }
        for (const p of changed) {
          const was = before[p.item]
          const now = current[v.rule][p.item]
          if (was && was.value !== undefined && now && now.value !== undefined && was.value !== now.value) p.diff = diffLines(was.value, now.value)
        }
      }
    }, { modulesFrom: config.cdsRoot })
  } finally {
    newRun()
  }
  return warnings
}

/**
 * Changed code ends up in the output, so make sure a CI system doesn't read a line of it as a
 * command ("::set-output::", "##[...]", "##vso[...]") and a terminal doesn't act on control characters.
 */
function harmless (line) {
  return line.replace(/^(\s*)::/, '$1\\::').replace(/##(?=(vso)?\[)/gi, '##\\').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '\ufffd')
}

function headline ({ violations, owners }) {
  if (violations.length) return 'cds-guard: protected items changed.'
  if (owners.length) return 'cds-guard: protected items match their lock files, but their approvers don\'t apply as configured.'
  return 'cds-guard: all protected items match their lock files.'
}

function formatText (result) {
  const out = result.warnings.map(w => `warning: ${w}`)
  out.push(headline(result))
  if (!result.ok) out.push('')
  for (const v of result.violations) {
    out.push(`✗ rule "${v.rule}"${v.description ? ` (${v.description})` : ''}`)
    for (const p of v.problems) {
      out.push(`    ${p.kind.padEnd(13)} ${p.item}  ${p.detail}`)
      for (const line of p.diff || []) out.push(`        ${line}`)
    }
    out.push(`  ${v.fix}\n`)
  }
  for (const o of result.owners) out.push(`✗ ${o.file}: ${o.detail}.`, `  ${o.fix}\n`)
  return out.join('\n').split('\n').map(harmless).join('\n')
}

/** The whole result. "##" is written as an escape, because CI systems act on "##[" and "##vso[". */
function formatJson (result) { return JSON.stringify(result, null, 2).replace(/##/g, '\\u0023#') }

/** One test case per rule, plus one per approver file with a problem. */
function formatJunit (result) {
  // XML 1.0 has no way to write most control characters.
  const esc = s => String(s).replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '\ufffd').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/##/g, '&#35;#')
  const failed = (name, message, text) => `  <testcase classname="cds-guard" name="${esc(name)}"><failure message="${esc(message)}">${esc(text)}</failure></testcase>`
  const passed = name => `  <testcase classname="cds-guard" name="${esc(name)}"/>`
  const bad = new Set(result.violations.map(v => v.rule))
  const failures = [
    ...result.violations.map(v => failed(v.rule, `${v.problems.length} protected item(s) changed`, [...v.problems.flatMap(p => [`${p.kind} ${p.item}: ${p.detail}`, ...(p.diff || []).map(l => `    ${l}`)]), v.fix].join('\n'))),
    ...result.owners.map(o => failed(o.file, 'approvers don\'t apply as configured', `${o.detail}. ${o.fix}`))
  ]
  const passes = result.rules.filter(id => !bad.has(id)).map(passed)
  if (!failures.length && !passes.length) passes.push(passed('all-rules'))
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="cds-guard" tests="${failures.length + passes.length}" failures="${failures.length}">\n${[...failures, ...passes].join('\n')}\n</testsuite>\n`
}

/** Every finding with a file and line, paths relative to the current directory. */
function findings (result, root, cwd = process.cwd()) {
  const rel = (base, f) => path.relative(cwd, path.join(base, f)).split(path.sep).join('/')
  const list = []
  for (const v of result.violations) {
    for (const p of v.problems) {
      list.push({
        file: rel(root, p.file || CONFIG),
        line: p.line || 1,
        title: `cds-guard: rule "${v.rule}" ${p.kind}`,
        message: `${p.item}: ${p.detail}. ${v.fix}`,
        check: `${v.rule}/${p.kind}`,
        id: `${v.rule}|${p.kind}|${p.item}`
      })
    }
  }
  const top = gitRoot(root)
  for (const o of result.owners) list.push({ file: rel(top, o.file), line: o.line || 1, title: 'cds-guard: approvers don\'t apply', message: `${o.detail}. ${o.fix}`, check: 'approvers/outdated', id: `owners|${o.file}|${o.detail}` })
  return list
}

/** GitHub Actions workflow commands, shown on the changed lines of the pull request. */
function formatGithub (result, root, cwd) {
  const data = s => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
  const prop = s => data(s).replace(/:/g, '%3A').replace(/,/g, '%2C')
  const lines = result.warnings.map(w => `::warning title=cds-guard::${data(w)}`)
  for (const f of findings(result, root, cwd)) lines.push(`::error file=${prop(f.file)},line=${f.line},title=${prop(f.title)}::${data(f.message)}`)
  return lines.join('\n')
}

/** Azure Pipelines logging commands, shown on the build summary and the pull request. */
function formatAzure (result, root, cwd) {
  const esc = s => String(s).replace(/%/g, '%AZP25').replace(/;/g, '%3B').replace(/\]/g, '%5D').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
  const lines = result.warnings.map(w => `##vso[task.logissue type=warning]${esc(w)}`)
  for (const f of findings(result, root, cwd)) lines.push(`##vso[task.logissue type=error;sourcepath=${esc(f.file)};linenumber=${f.line}]${esc(`${f.title}: ${f.message}`)}`)
  return lines.join('\n')
}

/** GitLab Code Quality report, shown in the merge request widget and diff. */
function formatCodeQuality (result, root, cwd) {
  return JSON.stringify(findings(result, root, cwd).map(f => ({
    description: `${f.title}: ${f.message}`,
    check_name: f.check,
    fingerprint: crypto.createHash('sha256').update(f.id).digest('hex'),
    severity: 'blocker',
    location: { path: f.file, lines: { begin: f.line } }
  })), null, 2) + '\n'
}

module.exports = { check, formatText, formatJson, formatJunit, formatGithub, formatAzure, formatCodeQuality, findings }
