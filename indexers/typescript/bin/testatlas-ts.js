#!/usr/bin/env node
// @ts-check
// testatlas-ts: index a TypeScript / JavaScript test-automation repository into a TestAtlas map.
// Exit codes follow the TestAtlas contract: 0 ok · 1 completed with warnings · 2 fatal · 3 bad arguments.

// node:sqlite prints an ExperimentalWarning on Node 22/23; it is stable in use here, so keep stderr for real problems.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = /** @type {typeof process.emitWarning} */ ((warning, ...rest) => {
  const type = typeof rest[0] === 'string' ? rest[0] : /** @type {any} */ (rest[0])?.type;
  if (type === 'ExperimentalWarning' && String(warning).includes('SQLite')) return;
  return emitWarning(warning, .../** @type {any[]} */ (rest));
});

const { indexRepository, writeMap, sqliteProblem, TOOL_VERSION } = await import('../src/index.js');

const USAGE = `${TOOL_VERSION}
usage:
  testatlas-ts index [<repo-dir>] [options]   index a repository (default: the current directory)
      --output <file>    map path (default: ./codemap.db, replaced atomically)
      --include <glob>   only projects (package name or package.json path) matching; repeatable
      --exclude <glob>   skip projects matching; repeatable
      --verbose          progress on stderr
      --quiet            errors only
  testatlas-ts --version

Read the map with the TestAtlas tools: testatlas stats | report | map | impact | search, and testatlas-mcp.
exit codes: 0 ok · 1 completed with warnings · 2 fatal · 3 bad arguments`;

const args = process.argv.slice(2);
if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
  console.log(USAGE);
  process.exit(args.length === 0 ? 3 : 0);
}
if (args[0] === '--version') {
  console.log(TOOL_VERSION);
  process.exit(0);
}
if (args[0] !== 'index') {
  console.error(`unknown command '${args[0]}'\n\n${USAGE}`);
  process.exit(3);
}

/** @type {string|null} */ let root = null;
let output = 'codemap.db';
/** @type {string[]} */ const include = [];
/** @type {string[]} */ const exclude = [];
let verboseFlag = false, quiet = false;
for (let i = 1; i < args.length; i++) {
  const a = args[i];
  const value = () => {
    const v = args[++i];
    if (v === undefined) { console.error(`${a} needs a value`); process.exit(3); }
    return v;
  };
  if (a === '--output' || a === '-o') output = value();
  else if (a === '--include') include.push(value());
  else if (a === '--exclude') exclude.push(value());
  else if (a === '--verbose') verboseFlag = true;
  else if (a === '--quiet') quiet = true;
  else if (a.startsWith('-')) { console.error(`unknown option '${a}'\n\n${USAGE}`); process.exit(3); }
  else if (root === null) root = a;
  else { console.error(`unexpected argument '${a}'`); process.exit(3); }
}

// Check before the work, not after it: an old Node would index the whole repository and then fail to write.
const problem = sqliteProblem();
if (problem) {
  console.error(`error: ${problem}`);
  process.exit(2);
}

const started = Date.now();
const result = indexRepository(root ?? process.cwd(), {
  include, exclude, verbose: verboseFlag ? (m) => console.error(m) : undefined,
});

try {
  writeMap(result, output);
} catch (err) {
  console.error(`could not write map '${output}': ${/** @type {Error} */ (err).message}`);
  process.exit(2);
}

const errors = result.diagnostics.filter((d) => d.severity === 'error');
const warnings = result.diagnostics.filter((d) => d.severity === 'warning');
const unbound = result.edges.filter((e) => e.edgeKind === 'unbound').length;
if (!quiet) {
  console.log(`Indexed ${result.projects.length} project(s): ${result.classes.length} class(es), ${result.methods.length} method(s), ` +
    `${result.stepDefinitions.length} step definition(s). gherkin: ${result.features.length} feature(s), ${result.scenarios.length} scenario(s), ` +
    `${result.scenarioSteps.length} step(s) (${result.scenarioSteps.length - unbound} bound, ${unbound} unbound). ` +
    `endpoints: ${result.endpoints.length}. diagnostics: ${result.diagnostics.length} (${errors.length} error(s), ${warnings.length} warning(s)). ` +
    `-> ${output} (${Date.now() - started} ms)`);
  for (const d of warnings.slice(0, 10)) console.log(`  warning [${d.code}] ${d.message}`);
  if (warnings.length > 10) console.log(`  … and ${warnings.length - 10} more warning(s)`);
}
for (const d of errors) console.error(`error [${d.code}] ${d.message}`);

process.exit(result.outcome === 'fatal' ? 2 : result.outcome === 'warnings' ? 1 : 0);
