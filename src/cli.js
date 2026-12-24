'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { loadConfig, ConfigError } = require('./config')
const { lock, TOOL_VERSION } = require('./lock')
const { check, formatText, formatJson, formatJunit, formatGithub, formatAzure, formatCodeQuality } = require('./check')
const codeowners = require('./codeowners')
const { init } = require('./init')
const skill = require('./skill')
const { collectRule, newRun } = require('./collect')
const { toPosix } = require('./files')
const { gitRoot, guardFolder, command } = require('./repo')

const HELP = `cds-guard ${TOOL_VERSION}
Stops accidental changes to protected CDS entities, annotations, code blocks and files.

Usage: cds-guard <command> [options]

Commands:
  init [--force]           Create .guard/protected.yml; --force overwrites it
  lock [--rule ID]...      Write the lock files for all rules, or the given ones
  check [--format F] [--junit FILE] [--codequality FILE] [--base REF]
                           Compare against the lock files; exit code 1 on changes
                           F: text (default), json, junit, github, azure.
                           github and azure mark each finding on its file and line.
                           --junit and --codequality also write a JUnit or GitLab
                           Code Quality report to FILE. --base shows how each
                           changed item looked at the git ref REF
  codeowners [--platform P] [--write [FILE]] [--branch B] [--check]
                           Print (or write) the approver block for P:
                           github (default), gitlab, bitbucket, azure.
                           --write uses the file the platform reads already.
                           --branch is the target branch of the azure policies.
                           --check fails when a written block is out of date
                           or doesn't apply
  list                     Show every protected item and its rule; exit code 2
                           when one can't be found
  skill [--write [DIR]]    Print (or write) the agent skill for AI coding agents;
                           --write puts it in DIR/cds-guard/SKILL.md
                           (default DIR: .claude/skills)

Options:
  --root DIR               Folder that holds .guard (default: current directory)
  -h, --help               Show this help
  -v, --version            Show the version

Exit codes: 0 ok, 1 protected items changed or approvers don't apply,
2 usage or configuration error, or an item that can't be found.`

function parseArgs (argv) {
  const opts = { _: [], rule: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => { const v = argv[++i]; if (v === undefined || v.startsWith('--')) throw new ConfigError(`${a} needs a value`); return v }
    if (a === '-h' || a === '--help') opts.help = true
    else if (a === '-v' || a === '--version') opts.version = true
    else if (a === '--root') opts.root = next()
    else if (a === '--rule') opts.rule.push(next())
    else if (a === '--format') opts.format = next()
    else if (a === '--junit') opts.junit = next()
    else if (a === '--codequality') opts.codequality = next()
    else if (a === '--base') opts.base = next()
    else if (a === '--check') opts.check = true
    else if (a === '--platform') opts.platform = next()
    else if (a === '--branch') opts.branch = next()
    else if (a === '--force') opts.force = true
    else if (a === '--write') opts.write = (argv[i + 1] && !argv[i + 1].startsWith('-')) ? argv[++i] : true
    else if (a.startsWith('-')) throw new ConfigError(`unknown option ${a}`)
    else opts._.push(a)
  }
  return opts
}

// The options each command takes, besides --root.
const COMMANDS = {
  init: ['force'],
  lock: ['rule'],
  check: ['format', 'junit', 'codequality', 'base'],
  codeowners: ['platform', 'write', 'branch', 'check'],
  list: [],
  skill: ['write']
}

/** Reject what a command would otherwise ignore, such as "lock my-rule" locking every rule. */
function checkUsage (cmd, opts) {
  const extra = opts._[1]
  if (extra !== undefined) throw new ConfigError(`"${cmd}" takes no argument "${extra}".${cmd === 'lock' ? ` To lock one rule: lock --rule ${extra}` : ''}`)
  for (const [name, value] of Object.entries(opts)) {
    if (name === '_' || name === 'root' || (name === 'rule' && !value.length)) continue
    if (!COMMANDS[cmd].includes(name)) throw new ConfigError(`"${cmd}" has no option --${name}. Run "cds-guard --help".`)
  }
  if (cmd !== 'codeowners') return
  if (opts.check && (opts.write || opts.platform || opts.branch)) throw new ConfigError('--check looks at every written block, so it can\'t be combined with --write, --platform or --branch')
  if (opts.branch && opts.platform !== 'azure') throw new ConfigError('--branch only works with --platform azure')
}

async function main (argv, io = { out: s => process.stdout.write(s + '\n'), err: s => process.stderr.write(s + '\n') }) {
  let opts
  try { opts = parseArgs(argv) } catch (e) { io.err(`cds-guard: ${e.message}`); return 2 }
  if (opts.version) { io.out(TOOL_VERSION); return 0 }
  const cmd = opts._[0]
  if (opts.help || !cmd) { io.out(HELP); return opts.help ? 0 : 2 }
  if (!Object.hasOwn(COMMANDS, cmd)) { io.err(`cds-guard: unknown command "${cmd}". Run "cds-guard --help".`); return 2 }
  const root = path.resolve(opts.root || process.cwd())
  try {
    checkUsage(cmd, opts)
    switch (cmd) {
      case 'init': {
        const r = init(root, { force: opts.force })
        io.out(r.created
          ? `Created ${toPosix(path.relative(root, r.file))}. Add rules and guardOwners, then run "${command('lock', root)}" and "${command('codeowners --write', root)}".\nFor AI coding agents: "${command('skill --write', root)}" adds a skill that tells them how to work with the guard.`
          : `${toPosix(path.relative(root, r.file))} already exists (use --force to overwrite).`)
        return 0
      }
      case 'lock': {
        const config = loadConfig(root)
        const { written, problems } = await lock(root, config, { rules: opts.rule })
        for (const w of written) {
          if (w.unchanged) { io.out(`unchanged ${w.rule}: ${w.items} item(s) in ${w.file}`); continue }
          io.out(`locked ${w.rule}: ${w.items} item(s) -> ${w.file}`)
          if (w.created) continue
          if (w.scopeChanged) io.out('    scope-changed (rule definition)')
          for (const k of w.changed) io.out(`    changed       ${k}`)
          for (const k of w.added) io.out(`    added         ${k}`)
          for (const k of w.removed) io.out(`    removed       ${k}`)
        }
        for (const p of problems) {
          io.err(`cannot lock rule "${p.rule}":`)
          for (const m of p.missing) io.err(`    ${m}`)
        }
        return problems.length ? 2 : 0
      }
      case 'check': {
        const config = loadConfig(root)
        const format = opts.format || 'text'
        if (!['text', 'json', 'junit', 'github', 'azure'].includes(format)) throw new ConfigError(`unknown format "${format}"`)
        const result = await check(root, config, { base: opts.base })
        if (format === 'json') io.out(formatJson(result))
        else if (format === 'junit') io.out(formatJunit(result))
        else {
          const marks = format === 'github' ? formatGithub(result, root) : format === 'azure' ? formatAzure(result, root) : ''
          if (marks) io.out(marks)
          ;(result.ok ? io.out : io.err)(formatText(result))
        }
        const report = (name, content) => {
          const file = path.resolve(process.cwd(), name)
          fs.mkdirSync(path.dirname(file), { recursive: true })
          fs.writeFileSync(file, content)
        }
        if (opts.junit) report(opts.junit, formatJunit(result))
        if (opts.codequality) report(opts.codequality, formatCodeQuality(result, root))
        return result.ok ? 0 : 1
      }
      case 'codeowners': {
        const config = loadConfig(root)
        if (opts.check) {
          const { files, problems, warnings } = codeowners.verify(root, config)
          for (const w of warnings) io.err(`warning: ${w}`)
          if (!files.length) { io.err(`cds-guard: no generated approver block found. Run "${command('codeowners --write', root)}" first.`); return 1 }
          for (const f of files) if (f.ok) io.out(`up to date: ${f.file}`)
          for (const p of problems) io.err(`${p.file}: ${p.detail}. ${p.fix}`)
          return problems.length ? 1 : 0
        }
        const platform = opts.platform || 'github'
        if (!codeowners.PLATFORMS.includes(platform)) throw new ConfigError(`unknown platform "${platform}" (${codeowners.PLATFORMS.join(', ')})`)
        const folder = guardFolder(root)
        if (platform === 'azure') {
          const script = codeowners.azureScript(config, { branch: opts.branch, folder })
          if (opts.write) {
            const file = opts.write === true ? path.join(root, codeowners.DEFAULT_FILE.azure) : path.resolve(gitRoot(root), opts.write)
            fs.mkdirSync(path.dirname(file), { recursive: true })
            fs.writeFileSync(file, script, { mode: 0o755 })
            io.out(`wrote ${toPosix(path.relative(gitRoot(root), file))}`)
          } else io.out(script.trimEnd())
          return 0
        }
        if (!opts.write) {
          io.out(codeowners.block(config, platform, { file: codeowners.targetFile(root, platform), folder }).trimEnd())
          return 0
        }
        const r = codeowners.writeOwners(root, config, platform, { file: opts.write === true ? undefined : opts.write })
        io.out(`updated ${r.file}${r.moved ? ' and moved the block to the end, because later lines overrode it' : ''}`)
        for (const w of r.warnings) io.err(`warning: ${w}`)
        for (const p of r.problems) io.err(`${p.file}: ${p.detail}. ${p.fix}`)
        return r.problems.length ? 1 : 0
      }
      case 'list': {
        const config = loadConfig(root)
        newRun()
        let missing = false
        for (const rule of config.rules) {
          io.out(`${rule.id}  (approvers: ${rule.approvers.join(', ') || 'guard owners'})`)
          const items = await collectRule(rule, root, config)
          for (const [k, v] of Object.entries(items)) {
            io.out(`    ${k}${v.missing ? `  !! ${v.missing}` : ''}`)
            if (v.missing) missing = true
          }
        }
        return missing ? 2 : 0
      }
      case 'skill': {
        if (!opts.write) { io.out(skill.content().trimEnd()); return 0 }
        const r = skill.writeSkill(root, opts.write === true ? undefined : opts.write)
        io.out(`${r.status} ${toPosix(path.relative(root, r.file))}`)
        return 0
      }
    }
  } catch (e) {
    io.err(`cds-guard: ${e.message}`)
    return 2
  }
}

module.exports = { main, parseArgs }
