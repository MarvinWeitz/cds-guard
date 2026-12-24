'use strict'
const fs = require('node:fs')
const path = require('node:path')

/** The Git root at or above `root`; `root` itself outside a Git repository. */
function gitRoot (root) {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir
    if (dir === path.dirname(dir)) return path.resolve(root)
  }
}

/** Where the guard lives inside the Git repository: "" at the top, else a path such as "apps/shop". */
function guardFolder (root) {
  return path.relative(gitRoot(root), path.resolve(root)).split(path.sep).join('/')
}

/** A cds-guard command to run from the current directory for the guard in `root`. */
function command (args, root) {
  const rel = path.relative(process.cwd(), path.resolve(root)).split(path.sep).join('/')
  const where = rel ? ` --root ${/\s/.test(rel) ? `'${rel}'` : rel}` : ''
  return `npx @cbs-consulting/cds-guard ${args}${where}`
}

module.exports = { gitRoot, guardFolder, command }
