// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/** Directories never indexed: dependencies, build output, reports, generated playwright-bdd specs, VCS/tool dirs. */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'playwright-report', 'test-results',
  'allure-results', 'allure-report', 'reports', 'tmp', 'temp']);
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const DECLARATION = /\.d\.[cm]?ts$/i;
const MINIFIED = /\.min\.js$/i;

/**
 * @typedef {{ dir:string, relPath:string, name:string, targetFramework:string|null, dependencies:string[], isWorkspaceRoot:boolean }} PackageInfo
 * @typedef {{ packages:PackageInfo[], sources:string[], features:string[] }} Discovery
 */

/**
 * Walk a repository: every package.json (each is a project), source files and .feature files, in sorted order.
 * Dot-directories (.git, .github, .features-gen, .next, …) and the build/report directories above are skipped.
 * @param {string} root absolute
 * @returns {Discovery}
 */
export function discover(root) {
  /** @type {string[]} */ const manifests = [];
  /** @type {string[]} */ const sources = [];
  /** @type {string[]} */ const features = [];

  /** @param {string} dir */
  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
        walk(full);
      } else if (e.isFile()) {
        if (e.name === 'package.json') manifests.push(full);
        else if (e.name.endsWith('.feature')) features.push(full);
        else if (SOURCE.test(e.name) && !DECLARATION.test(e.name) && !MINIFIED.test(e.name)) sources.push(full);
      }
    }
  }
  walk(root);

  /** @type {PackageInfo[]} */
  const packages = manifests.map((m) => readPackage(root, m));
  return { packages, sources, features };
}

/** @param {string} root @param {string} manifest @returns {PackageInfo} */
function readPackage(root, manifest) {
  const dir = path.dirname(manifest);
  /** @type {any} */
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(manifest, 'utf8')); } catch { /* unreadable manifest: still a project */ }
  const deps = new Set();
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'])
    for (const name of Object.keys(pkg?.[field] ?? {})) deps.add(name);
  return {
    dir,
    relPath: toPosix(path.relative(root, manifest)),
    name: typeof pkg?.name === 'string' && pkg.name.length > 0 ? pkg.name : path.basename(dir),
    targetFramework: tsconfigTarget(dir),
    dependencies: [...deps].sort(),
    isWorkspaceRoot: Array.isArray(pkg?.workspaces) || Array.isArray(pkg?.workspaces?.packages),
  };
}

/** compilerOptions.target from the package's tsconfig.json (JSONC), if any. @param {string} dir */
function tsconfigTarget(dir) {
  const file = path.join(dir, 'tsconfig.json');
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = ts.parseConfigFileTextToJson(file, fs.readFileSync(file, 'utf8'));
    const target = parsed.config?.compilerOptions?.target;
    return typeof target === 'string' ? target.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** @param {string} p */
export function toPosix(p) {
  return p.split(path.sep).join('/');
}

/**
 * Project-name / path glob (spec §7 --include / --exclude): `*` within a segment, `**` across segments.
 * @param {string} glob @param {string} name @param {string} relPath
 */
export function globMatches(glob, name, relPath) {
  const re = new RegExp('^' + glob.split('**').map((part) => part.split('*').map(escapeRegex).join('[^/]*')).join('.*') + '$');
  return re.test(name) || re.test(relPath);
}

/** @param {string} s */
function escapeRegex(s) {
  return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}
