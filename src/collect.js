'use strict'
const path = require('node:path')
const { collectCds, resetCache: resetCds } = require('./cds')
const { collectPaths, collectJson, toPosix } = require('./files')
const { collectMarkers, resetCache: resetMarkers } = require('./markers')
const { hashJson } = require('./hash')

/**
 * Hash of what a rule protects (not who approves): changing the scope needs a re-lock. The keys are
 * listed one by one: add a new option only when a rule uses it, or every lock file becomes outdated.
 */
function ruleScopeHash (rule, root, config) {
  const { id, cds, annotations, ignoreAnnotations, markers, markerFiles, paths, json } = rule
  const scope = { id, cds, annotations, ignoreAnnotations, markers, markerFiles, paths, json }
  // The same name can mean something else in another model, so the model is part of the scope.
  if (cds.length || annotations.length) {
    const cdsRoot = toPosix(path.relative(root, config.cdsRoot))
    if (cdsRoot) scope.cdsRoot = cdsRoot
    if (config.cdsModel.length) scope.cdsModel = config.cdsModel
  }
  return hashJson(scope)
}

async function collectRule (rule, root, config) {
  return {
    ...(await collectCds(rule, config, root)),
    ...collectMarkers(rule, root, config),
    ...collectPaths(rule, root, config),
    ...collectJson(rule, root)
  }
}

/** Caches live for one lock/check run only, so a long-lived process sees file changes. */
function newRun () { resetCds(); resetMarkers() }

module.exports = { collectRule, ruleScopeHash, newRun }
