# Changelog

What changed in each release of cds-guard, newest first. Add your change under "Unreleased" in
the same pull request. To release, raise the version and rename "Unreleased" to that version and
the date.

## 0.2.0 - 2026-12-24

### Upgrading from 0.1

`check` finds changes it missed before, so some fingerprints are new and `check` can fail until you
lock again. Pipelines set up with 0.1 pick up 0.2.0 by themselves on the day it is released, unless
the project has its own copy of cds-guard installed. To upgrade later, set the version in the
pipeline to `0.1.1`.

1. Run `npx @cbs-consulting/cds-guard check` with your installed 0.1 version, on main. It must pass:
   the new lock files accept whatever is in the project now.
2. Install 0.2.0: `npm install --save-dev @cbs-consulting/cds-guard@0.2.0`.
3. Update the pipeline. On GitHub, use `cbs-consulting/cds-guard@v0.2.0`. On GitLab, change the tag
   in the include address. On Azure DevOps and Bitbucket, copy the new template.
4. Run `npx @cbs-consulting/cds-guard lock`. It stops when `protected.yml` has a key it doesn't know
   or two rule ids that differ only in upper and lower case; correct those first. If you removed a
   rule earlier, delete its lock file.
5. Run `npx @cbs-consulting/cds-guard codeowners --write` with your `--platform`. On Azure DevOps,
   also run the script it writes.
6. Merge all of it in one pull request. `lock` leaves the lock files of unaffected rules as they are:
   plain text files, ordinary marker blocks, elements with a built-in type, and JSON values without
   `$` keys. Only the approvers of the other rules are asked. Pull requests that are open at that
   time need main merged into them.

Scripts of your own can need a change: `check` no longer accepts `--rule`, `lock my-rule` is now
`lock --rule my-rule`, and `list` exits with 2 when an item can't be found.

### What counts as a change

- CDS items: `check` notices a change in a named type an item uses, such as a new enum value or a
  changed field of a structured type, and in annotation values under keys that start with `$`, such
  as `$Type`. With `ignoreAnnotations`, an element called `doc` counts.
- Protecting a CDS service or context now covers everything in it. Before, only the annotations on
  the service itself counted.
- `cds` and `annotations` also accept bound actions, parameters and elements of named types, such
  as `my.app.Orders.cancel.reason`.
- Upgrading to `@sap/cds` 10 no longer changes the hashes of annotations with expressions.
- Pointing `cds.root` or `cds.model` at another model needs a new lock.
- When the project's own `@sap/cds` is installed but fails to load, cds-guard says so instead of
  using another copy.
- Files: a changed byte in a binary file or an umlaut in a Latin-1 file counts.
- Marker blocks: code on the same line as a marker counts, a block can start and end on one line,
  and `<!-- @protected-end -->` works. Blocks are found in every text file, not only in a list of
  file types; without `markerFiles`, documentation such as `.md` files is left out. `check` warns
  about a block that no rule names.
- `paths` and `markerFiles` skip `gen` folders everywhere, files that Git ignores, and links to
  folders. A pattern that names a `dist`, `gen` or `node_modules` folder now finds the files in it,
  and a pattern without files says why.
- JSON: values under keys that start with `$` and long numbers count, and files with a byte order
  mark can be read. The pointer `/` now means the key `""`, as in RFC 6901; use `""` for the whole
  file.

### Approvers

- `check` now fails when a generated CODEOWNERS block or `.guard/azure-policies.sh` no longer
  matches `protected.yml`, so a changed approver list can't be forgotten. After upgrading, run
  `cds-guard codeowners --write` once: the block now also gives the guard owners the CODEOWNERS
  file itself. Until then `check` only warns, as long as the approvers are correct.
  `cds-guard codeowners --check` runs only this comparison.
- `codeowners --write` writes into the CODEOWNERS file your platform already reads. Before, it could
  create a second file that switched off the existing one, with all owners in it.
- `check` fails when the generated approvers don't apply, because the platform reads another
  CODEOWNERS file or a later line overrides the block. `codeowners --write` fixes both.
- `check` fails when a rule was removed from `protected.yml` but its lock file is still there, so a
  rule can't be removed without its approvers. Before, this was a warning. If you removed a rule
  earlier, delete its lock file.
- `check` warns when changes need nobody's approval: `guardOwners` is empty, a rule has no
  approvers, or there is no generated approver file.
- With `--root` on a subfolder, `codeowners` writes the CODEOWNERS file at the Git root, with paths
  that start there. Several projects in one repository each get their own block. A file name after
  `--write` starts at the Git root, and so do `guardPaths` with a leading `/`. For Azure DevOps, run
  the new script and delete the policies an older script created for a subfolder by hand.
- `codeowners --write` repairs a block without its `END` line and removes duplicates. It refuses
  approver names that CODEOWNERS can't hold, such as names with spaces, and escapes spaces in paths.
- `codeowners --platform bitbucket --write` writes `.bitbucket/CODEOWNERS`, where Bitbucket
  reads it. An existing `CODEOWNERS` in the repository root is still checked.
- The Azure DevOps policy script replaces the policies of earlier runs, so it can run again after
  approvers change.

### Commands and configuration

- `check --base REF` shows how each changed item looked at a git ref, as a short diff under the
  finding. The GitHub Action and the CI templates pass the pull request's target branch.
- `check --format github` and `--format azure` mark each finding on its file and line in the
  pull request, and `--codequality FILE` writes a GitLab Code Quality report. The GitHub Action,
  the Azure Pipelines template and the GitLab template use them.
- `lock` lists what changed in each lock file and leaves lock files without changes untouched.
- Unknown keys in `protected.yml` are an error that names the key. Before, a typo such as `approver`
  was ignored and left the rule without approvers. Values of the wrong kind are errors too.
- Commands reject arguments and options they don't take. `lock my-rule` locked every rule, and
  `check --rule` checked everything; use `lock --rule my-rule`.
- Rule ids that are numbers work with `--rule`; lock such rules again once. Ids that differ only in
  upper and lower case are an error, because they share a lock file on Windows and macOS.
- When a rule fails and another cds-guard version wrote its lock file, `check` says so.
- `check --base` shows differences for models that use npm packages, and a rule it can't read at
  the base no longer hides the differences of the others. It no longer makes a full clone shallow
  or forgets other Git worktrees.
- Changed content in the output can't act as a GitHub Actions or Azure Pipelines command any more,
  and control characters no longer break the JUnit report. The JUnit report lists every rule.
- `list` exits with 2 when an item can't be found, and the help shows `init --force`.
- Messages show commands with the full package name, and with `--root` when it is needed.

### Pipelines, agents and docs

- The GitHub Action runs the cds-guard version of its own tag, and the CI templates install the
  exact version they name, outside the project. Before, they ran the newest 0.x version, or
  whatever copy the project had installed. `version` in the action is now empty by default.
- The README recommends an exact version, `cbs-consulting/cds-guard@v0.2.0`. Tags are only created
  once their version is on npm.
- The README describes where the platforms differ: how many of a rule's approvers must agree, what
  happens to approvals after new commits, and how to keep pull requests up to date. It no longer
  says that Bitbucket can require approval from code owners, because Bitbucket has no such check.
- The Azure Pipelines template uses `bash` steps instead of `script`, which failed on Windows
  agents.
- All commands in the docs use the full package name, `npx @cbs-consulting/cds-guard`.
- New agent skill for AI coding agents such as Claude Code. `cds-guard skill --write` puts it in
  `.claude/skills/cds-guard/SKILL.md` (or another folder). It tells the agent how to set up the
  guard, to check whether a file is protected before editing it, to run `check` afterwards, and to
  lock only changes the user asked for.
- The repository is now an agent plugin (`plugin.json` and `.claude-plugin/plugin.json`), so the
  skill installs from the cbs Agentic Marketplace with `/plugin install cds-guard@cbs-consulting`
  in Claude Code, and the same way in GitHub Copilot CLI and Codex.
- New `examples/` folder with a complete configuration for GitHub, GitLab, Bitbucket Cloud and
  Azure DevOps. Each one shows other kinds of rules and how the platform names users, groups,
  teams and roles as approvers.
- Each release moves the `v0` tag, for `uses: cbs-consulting/cds-guard@v0`.
- There is no Docker image any more. CI systems without Node.js run `npx @cbs-consulting/cds-guard
  check` in a `node:22` container, after `npm ci` so the project's own `@sap/cds` is used.

## 0.1.1 - 2026-11-11

- The package is now published from the release workflow, with npm provenance that links each
  version to the commit and workflow run that built it.

## 0.1.0 - 2026-11-11

- Published on npm as `@cbs-consulting/cds-guard`; the command stays `cds-guard`.
- First version. `cds-guard check` fails a pipeline when a protected CDS entity, element or
  annotation, a code block between `@protected-begin` and `@protected-end`, a file or a value in a
  JSON file changes without its lock file being updated.
- `cds-guard lock` writes one lock file per rule to `.guard/locks/`. Changing a protected item
  means updating its lock file, and the lock file needs approval from the rule's approvers.
- `cds-guard codeowners` writes those approvers to CODEOWNERS for GitHub, GitLab and Bitbucket,
  or prints `az repos policy` commands for Azure DevOps.
- `cds-guard init` creates `.guard/protected.yml`, and `cds-guard list` shows every protected item.
- `check --format json` and `--format junit` for pipelines that show test results.
- Ready-made CI steps for GitHub Actions, Azure Pipelines, Bitbucket Pipelines and GitLab CI.
- Works the same on Windows, macOS and Linux: messages show paths with `/`, and line endings do not change hashes.
