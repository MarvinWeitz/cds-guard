'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

function git (cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/** The commit for `ref`, fetching it from origin first when a shallow clone does not have it. */
function resolveCommit (root, ref) {
  const branch = ref.replace(/^refs\/heads\//, '')
  for (const name of [ref, `refs/remotes/origin/${branch}`]) {
    try { return git(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]) } catch { /* try next */ }
  }
  // --depth=1 would cut off the history of a full clone.
  const depth = git(root, ['rev-parse', '--is-shallow-repository']) === 'true' ? ['--depth=1'] : []
  git(root, ['fetch', '--quiet', ...depth, '--no-tags', 'origin', ref])
  return git(root, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'])
}

function isDir (p) { try { return fs.statSync(p).isDirectory() } catch { return false } }

/**
 * Link the installed node_modules between `from` and the Git root into the checkout in `dir`, so the
 * model there finds its npm packages. Workspace packages point at their folder in the checkout, not
 * at the current one. Adds the folders to remove before the checkout goes to `made`.
 */
function linkModules (top, dir, from, made) {
  const real = fs.realpathSync.native(from)
  const link = (target, at) => fs.symlinkSync(target, at, 'junction')
  const linkAll = (source, target) => {
    fs.mkdirSync(target)
    for (const name of fs.readdirSync(source)) {
      const entry = path.join(source, name)
      if (!isDir(entry)) continue
      const at = path.join(target, name)
      if (name.startsWith('@')) { linkAll(entry, at); continue }
      const found = path.relative(top, fs.realpathSync.native(entry))
      const inRepo = !found.startsWith('..') && !path.isAbsolute(found) && !found.split(path.sep).includes('node_modules')
      if (!inRepo) link(entry, at)
      else if (isDir(path.join(dir, found))) link(path.join(dir, found), at)
    }
  }
  for (let at = real; ; at = path.dirname(at)) {
    const rel = path.relative(top, at)
    if (rel.startsWith('..') || path.isAbsolute(rel)) break
    const source = path.join(at, 'node_modules')
    const target = path.join(dir, rel, 'node_modules')
    if (isDir(source) && isDir(path.dirname(target)) && !fs.existsSync(target)) { made.push(target); linkAll(source, target) }
    if (!rel) break
  }
}

/**
 * Check out `ref` into a temporary worktree, call fn with the folder that matches `root` there,
 * and remove the worktree again. `modulesFrom` is the folder whose npm packages the model uses.
 * Throws with a readable message when git cannot do it.
 */
async function withBase (root, ref, fn, { modulesFrom = root } = {}) {
  if (!ref || ref.startsWith('-')) throw new Error(`"${ref}" is not a git ref`)
  let top, commit
  try {
    top = fs.realpathSync.native(git(root, ['rev-parse', '--show-toplevel']))
    commit = resolveCommit(root, ref)
  } catch (e) {
    throw new Error(`cannot find base "${ref}" with git: ${String(e.stderr || e.message).trim().split('\n')[0]}`)
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-guard-base-'))
  const modules = []
  try {
    git(top, ['worktree', 'add', '--quiet', '--detach', dir, commit])
    if (isDir(modulesFrom)) linkModules(top, dir, modulesFrom, modules)
    return await fn(path.join(dir, path.relative(top, fs.realpathSync.native(root))))
  } finally {
    // The links go first, so nothing follows them into the real packages.
    for (const m of modules) fs.rmSync(m, { recursive: true, force: true })
    try { git(top, ['worktree', 'remove', '--force', dir]) } catch {
      fs.rmSync(dir, { recursive: true, force: true })
      // Forgets this worktree only. "worktree prune" would also drop the user's own missing ones.
      try { git(top, ['worktree', 'remove', '--force', dir]) } catch { /* git never knew it */ }
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

module.exports = { withBase }
