// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { discover, globMatches, toPosix } from './discover.js';
import { scanFile } from './scan.js';
import { parseFeature } from './gherkin.js';
import { classifyClass, classifyMethod, summariseProject, DEFAULT_OPTIONS } from './classify.js';
import { createBinder } from './bind.js';
import { Kinds } from './schema.js';
import { ordinal } from './model.js';

export { writeMap, sqliteProblem } from './write.js';
export { DEFAULT_OPTIONS } from './classify.js';

const VERSION = /** @type {{version:string}} */ (createRequire(import.meta.url)('../package.json')).version;
export const TOOL_VERSION = `testatlas-ts ${VERSION}`;

/**
 * @typedef {{ include?:string[], exclude?:string[], now?:()=>Date, options?:typeof DEFAULT_OPTIONS,
 *   verbose?:(message:string)=>void }} IndexOptions
 * @typedef {import('./scan.js').ScannedMethod & { kind?:string }} MethodHolder
 * @typedef {{ name:string, namespace:string, baseType:string|null, kind:string, facts:import('./classify.js').ClassFacts,
 *   heldTypeNames:Set<string>, filePath:string, lineStart:number, lineEnd:number, methods:MethodHolder[] }} ClassHolder
 * @typedef {{ info:import('./discover.js').PackageInfo|null, name:string, path:string, dir:string,
 *   targetFramework:string|null, dependencies:string[], classes:ClassHolder[],
 *   features:{ relPath:string, parsed:import('./gherkin.js').ParsedFeature }[] }} ProjectHolder
 */

/**
 * Index a TypeScript / JavaScript test-automation repository into the TestAtlas model (docs/schema.md).
 * Static, offline and deterministic — the same input gives the same rows in the same id order. Ids are
 * assigned in the C# indexer's canonical order: projects by (name, path); classes by (namespace, name, file,
 * line); methods by (name, signature, line); step definitions by (keyword, expression); features by path.
 * @param {string} rootArg
 * @param {IndexOptions} [opts]
 * @returns {import('./model.js').IndexResult}
 */
export function indexRepository(rootArg, opts = {}) {
  const root = path.resolve(rootArg);
  const options = opts.options ?? DEFAULT_OPTIONS;
  const now = opts.now ?? (() => new Date());
  const verbose = opts.verbose ?? (() => {});
  /** @type {import('./model.js').DiagnosticRow[]} */
  const diagnostics = [];
  const hash = crypto.createHash('sha256');
  const rel = (/** @type {string} */ p) => toPosix(path.relative(root, p));

  const meta = (/** @type {string} */ inputHash) => ({
    tool_version: TOOL_VERSION,
    generated_utc: now().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    solution_path: root,
    input_hash: inputHash,
    language: 'typescript',
    // cucumber-js / playwright-bdd match a regex step anywhere in the text; consumers honour this (docs/schema.md).
    step_regex_match: 'unanchored',
  });

  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    diagnostics.push({ severity: 'error', code: 'open_failed', message: `Not a directory: ${root}`, location: null });
    return emptyResult(meta(''), diagnostics);
  }

  const found = discover(root);
  verbose(`Found ${found.packages.length} package(s), ${found.sources.length} source file(s), ${found.features.length} feature file(s)`);

  // ---- Projects: each package.json; files outside every package fall to a root project ----
  /** @type {ProjectHolder[]} */
  let projects = found.packages.map((p) => ({
    info: p, name: p.name, path: p.relPath, dir: p.dir, targetFramework: p.targetFramework, dependencies: p.dependencies,
    classes: [], features: [],
  }));
  const ownerOf = (/** @type {string} */ file) => {
    let best = null;
    for (const p of projects)
      if ((file.startsWith(p.dir + path.sep) || file === p.dir) && (!best || p.dir.length > best.dir.length)) best = p;
    return best;
  };
  if ([...found.sources, ...found.features].some((f) => ownerOf(f) === null) && !projects.some((p) => p.dir === root)) {
    projects.push({ info: null, name: path.basename(root), path: '.', dir: root, targetFramework: null, dependencies: [], classes: [], features: [] });
  }

  const selected = new Set(projects.filter((p) =>
    (!opts.include?.length || opts.include.some((g) => globMatches(g, p.name, p.path)))
    && !(opts.exclude ?? []).some((g) => globMatches(g, p.name, p.path))));

  // ---- Extract ----
  /** @type {Map<string,string>} */ const fixtures = new Map();
  /** @type {string[]} */ const worldClasses = [];
  /** @type {Map<string, Map<string,string>>} */ const memberTypesByClass = new Map();
  /** @type {{name:string, regexps:string[]}[]} */ const parameterTypes = [];

  for (const pkg of found.packages) hash.update(`${rel(path.join(pkg.dir, 'package.json'))}\0`).update(readText(path.join(pkg.dir, 'package.json'))).update('\0');

  for (const file of found.sources) {
    const project = ownerOf(file);
    if (!project || !selected.has(project)) continue;
    const text = readText(file);
    const relFile = rel(file);
    hash.update(`${relFile}\0`).update(text).update('\0');

    let scan;
    try {
      scan = scanFile(file, text, options);
    } catch (err) {
      diagnostics.push({ severity: 'warning', code: 'source_parse_error', message: `Could not scan '${relFile}': ${/** @type {Error} */ (err).message}`, location: relFile });
      continue;
    }
    if (scan.syntaxErrors > 0)
      diagnostics.push({ severity: 'warning', code: 'source_parse_error', message: `'${relFile}' has ${scan.syntaxErrors} syntax error(s); indexed what parsed.`, location: relFile });

    for (const [k, v] of scan.fixtures) if (!fixtures.has(k)) fixtures.set(k, v);
    worldClasses.push(...scan.worldClasses);
    for (const [k, v] of scan.memberTypesByClass) if (!memberTypesByClass.has(k)) memberTypesByClass.set(k, v);
    parameterTypes.push(...scan.parameterTypes);

    const namespace = toPosix(path.relative(project.dir, path.dirname(file)));
    for (const c of scan.classes)
      project.classes.push({ ...c, namespace, kind: Kinds.Other, filePath: relFile });

    if (scan.module.length > 0) {
      // One module class per file holds its top-level step / hook / test registrations (docs/schema.md).
      const base = path.basename(file).replace(/\.(?:[cm]?[jt]s|[jt]sx)$/i, '');
      project.classes.push({
        name: base, namespace, baseType: null, kind: Kinds.Other, filePath: relFile,
        lineStart: Math.min(...scan.module.map((m) => m.lineStart)),
        lineEnd: Math.max(...scan.module.map((m) => m.lineEnd)),
        heldTypeNames: new Set(),
        methods: scan.module,
        facts: {
          name: base, baseTypeName: null, methodCount: scan.module.length,
          stepMethodCount: scan.module.filter((m) => m.isStep).length,
          testMethodCount: scan.module.filter((m) => m.isTest).length,
          hookMethodCount: scan.module.filter((m) => m.isHook).length,
          instanceMemberCount: 0, uiReferencingMembers: 0, apiReferencingMembers: 0, referencesUiType: false,
          referencesApiType: false, holdsOrConstructsApiMarker: false, constructedTypeNames: [], isStatic: false,
        },
      });
    }
  }

  for (const file of found.features) {
    const project = ownerOf(file);
    if (!project || !selected.has(project)) continue;
    const text = readText(file);
    const relFile = rel(file);
    hash.update(`${relFile}\0`).update(text).update('\0');
    const parsed = parseFeature(text);
    if (!parsed) {
      diagnostics.push({ severity: 'warning', code: 'feature_parse_error', message: `Could not parse feature file '${relFile}'.`, location: relFile });
      continue;
    }
    project.features.push({ relPath: relFile, parsed });
  }

  // A workspace root that owns no code or features is an aggregator, not a project (as a .sln is not one).
  projects = projects.filter((p) => selected.has(p) && !(p.info?.isWorkspaceRoot && p.classes.length === 0 && p.features.length === 0));

  // ---- Resolve fixture / World placeholders in used-type names ----
  /** @type {Map<string,string>} */
  const worldMembers = new Map();
  for (const w of worldClasses) for (const [k, v] of memberTypesByClass.get(w) ?? []) if (!worldMembers.has(k)) worldMembers.set(k, v);
  for (const p of projects)
    for (const c of p.classes)
      for (const m of c.methods)
        m.usedTypeNames = new Set([...m.usedTypeNames].map((n) =>
          n.startsWith('fixture:') ? fixtures.get(n.slice(8)) ?? ''
            : n.startsWith('this.') ? worldMembers.get(n.slice(5)) ?? ''
              : n).filter((n) => n.length > 0));

  // ---- Classify (spec §6): class kinds to an inheritance fixpoint, then method kinds ----
  const allClasses = projects.flatMap((p) => p.classes);
  for (const c of allClasses) c.kind = classifyClass(c.facts, options, () => null);
  for (let pass = 0; pass < 10; pass++) {
    /** @type {Map<string,string>} */
    const kindByName = new Map();
    for (const c of allClasses)
      if ((c.kind === Kinds.PageObject || c.kind === Kinds.ApiClient) && !kindByName.has(c.name)) kindByName.set(c.name, c.kind);
    let changed = false;
    for (const c of allClasses.filter((x) => x.kind === Kinds.Other)) {
      const k = classifyClass(c.facts, options, (n) => (n ? kindByName.get(n) ?? null : null));
      if (k !== Kinds.Other) { c.kind = k; changed = true; }
    }
    if (!changed) break;
  }
  for (const c of allClasses) for (const m of c.methods) m.kind = classifyMethod(m, c.kind);

  // ---- Assign ids in canonical order ----
  projects.sort((a, b) => ordinal(a.name, b.name) || ordinal(a.path, b.path));
  /** @type {import('./model.js').IndexResult} */
  const r = emptyResult({}, diagnostics);
  /** @type {{classId:number, baseName:string}[]} */ const classInherits = [];
  /** @type {{methodId:number, classId:number, names:Set<string>}[]} */ const methodUses = [];
  /** @type {{classId:number, names:Set<string>}[]} */ const classHolds = [];
  /** @type {{methodId:number, verb:string, route:string}[]} */ const endpointCalls = [];
  /** @type {import('./bind.js').BindableStep[]} */ const bindable = [];

  for (const p of projects) {
    const pid = r.projects.length + 1;
    const classes = [...p.classes].sort((a, b) =>
      ordinal(a.namespace, b.namespace) || ordinal(a.name, b.name) || ordinal(a.filePath, b.filePath) || a.lineStart - b.lineStart);
    /** @type {import('./model.js').ClassRow[]} */
    const projectClasses = [];
    for (const c of classes) {
      const cid = r.classes.length + projectClasses.length + 1;
      projectClasses.push({ id: cid, projectId: pid, name: c.name, namespace: c.namespace, baseType: c.baseType, kind: c.kind,
        filePath: c.filePath, lineStart: c.lineStart, lineEnd: c.lineEnd });
      if (c.facts.baseTypeName) classInherits.push({ classId: cid, baseName: c.facts.baseTypeName });
      if (c.heldTypeNames.size > 0) classHolds.push({ classId: cid, names: c.heldTypeNames });

      const methods = [...c.methods].sort((a, b) => ordinal(a.name, b.name) || ordinal(a.signature, b.signature) || a.lineStart - b.lineStart);
      for (const m of methods) {
        const mid = r.methods.length + 1;
        r.methods.push({ id: mid, classId: cid, projectId: pid, name: m.name, signature: m.signature, visibility: m.visibility,
          kind: m.kind ?? Kinds.Other, filePath: c.filePath, lineStart: m.lineStart, lineEnd: m.lineEnd });
        if (m.usedTypeNames.size > 0) methodUses.push({ methodId: mid, classId: cid, names: m.usedTypeNames });
        for (const e of m.endpointCalls) endpointCalls.push({ methodId: mid, verb: e.verb, route: e.route });
        const steps = [...m.steps].sort((a, b) => ordinal(a.keyword, b.keyword) || ordinal(a.expression, b.expression));
        for (const s of steps) {
          const sid = r.stepDefinitions.length + 1;
          r.stepDefinitions.push({ id: sid, methodId: mid, classId: cid, projectId: pid, keyword: s.keyword, expression: s.expression,
            expressionKind: s.expressionKind, parameters: m.parameters, filePath: c.filePath, lineStart: m.lineStart });
          bindable.push({ id: sid, expression: s.expressionKind === 'regex' ? s.expression.replace(/^\(\?i\)/, '') : s.expression,
            expressionKind: s.expressionKind, flags: s.flags, unsupported: !!s.unsupported });
          if (s.unsupported)
            diagnostics.push({ severity: 'warning', code: 'step_expression_unsupported',
              message: `Step '${s.expression}' is ${s.unsupported}; it binds nothing in this map.`, location: `${c.filePath}:${m.lineStart}` });
        }
      }
    }
    r.projects.push({ id: pid, name: p.name, path: p.path, targetFramework: p.targetFramework, kind: summariseProject(projectClasses) });
    r.classes.push(...projectClasses);

    for (const f of [...p.features].sort((a, b) => ordinal(a.relPath, b.relPath))) {
      const fid = r.features.length + 1;
      r.features.push({ id: fid, projectId: pid, name: f.parsed.name, description: f.parsed.description, tags: f.parsed.tags.join(' '), filePath: f.relPath });
      for (const sc of f.parsed.scenarios) {
        const scid = r.scenarios.length + 1;
        r.scenarios.push({ id: scid, featureId: fid, projectId: pid, name: sc.name, kind: sc.kind,
          tags: [...f.parsed.tags, ...sc.ownTags].join(' '), exampleRowCount: sc.exampleRowCount, filePath: f.relPath, lineStart: sc.line });
        sc.steps.forEach((st, i) => {
          r.scenarioSteps.push({ id: r.scenarioSteps.length + 1, scenarioId: scid, projectId: pid, keyword: st.keyword, text: st.text,
            ordinal: i, hasDocString: st.hasDocString, hasDataTable: st.hasDataTable, filePath: f.relPath, lineStart: st.line });
        });
      }
    }
  }

  // ---- binds_to / unbound (keyword-agnostic, repository-wide) ----
  const binder = createBinder(bindable, parameterTypes);
  for (const id of binder.uncompilable) {
    const sd = r.stepDefinitions[id - 1];
    diagnostics.push({ severity: 'warning', code: 'step_expression_invalid',
      message: `Step expression does not compile and binds nothing: ${sd.expression}`, location: `${sd.filePath}:${sd.lineStart}` });
  }
  for (const step of r.scenarioSteps) {
    const ids = binder.match(step.text).sort((a, b) => a - b);
    if (ids.length === 0) {
      r.edges.push({ fromKind: 'scenario_step', fromId: step.id, toKind: 'step_definition', toId: null, edgeKind: 'unbound', confidence: '' });
      continue;
    }
    const confidence = ids.length === 1 ? 'exact' : 'ambiguous';
    for (const id of ids)
      r.edges.push({ fromKind: 'scenario_step', fromId: step.id, toKind: 'step_definition', toId: id, edgeKind: 'binds_to', confidence });
  }

  // ---- inherits / uses_type / holds ----
  r.edges.push(...structuralEdges(r.classes, classInherits, methodUses, classHolds));

  // ---- references: workspace package dependencies ----
  /** @type {Map<string, number>} */
  const pidByName = new Map();
  for (const p of r.projects) if (!pidByName.has(p.name)) pidByName.set(p.name, p.id);
  /** @type {import('./model.js').EdgeRow[]} */
  const references = [];
  projects.forEach((p, i) => {
    for (const dep of p.dependencies) {
      const to = pidByName.get(dep);
      if (to !== undefined && to !== i + 1)
        references.push({ fromKind: 'project', fromId: i + 1, toKind: 'project', toId: to, edgeKind: 'references', confidence: '' });
    }
  });
  references.sort((a, b) => a.fromId - b.fromId || (a.toId ?? 0) - (b.toId ?? 0));
  r.edges.push(...references);

  // ---- endpoints: dedupe (verb, route); call sites → calls_endpoint ----
  const keys = [...new Map(endpointCalls.map((c) => [`${c.verb} ${c.route}`, { verb: c.verb, route: c.route }])).values()]
    .sort((a, b) => ordinal(a.route, b.route) || ordinal(a.verb, b.verb));
  r.endpoints = keys.map((k, i) => ({ id: i + 1, verb: k.verb, route: k.route }));
  const endpointId = new Map(r.endpoints.map((e) => [`${e.verb} ${e.route}`, e.id]));
  const callEdges = [...new Map(endpointCalls.map((c) => {
    const eid = /** @type {number} */ (endpointId.get(`${c.verb} ${c.route}`));
    return [`${c.methodId}:${eid}`, { methodId: c.methodId, endpointId: eid }];
  })).values()].sort((a, b) => a.methodId - b.methodId || a.endpointId - b.endpointId);
  for (const c of callEdges)
    r.edges.push({ fromKind: 'method', fromId: c.methodId, toKind: 'endpoint', toId: c.endpointId, edgeKind: 'calls_endpoint', confidence: '' });

  r.meta = meta(`sha256:${hash.digest('hex')}`);
  r.outcome = projects.length === 0 || (r.classes.length === 0 && r.features.length === 0) ? 'fatal'
    : diagnostics.some((d) => d.severity === 'error') ? 'warnings' : 'success';
  if (r.outcome === 'fatal' && !diagnostics.some((d) => d.code === 'nothing_to_index'))
    diagnostics.push({ severity: 'error', code: 'nothing_to_index', message: `No TypeScript/JavaScript classes, step definitions or feature files found under ${root}.`, location: null });
  return r;
}

/**
 * The C# BuildStructuralEdges, ported: inherits by simple base name (ambiguous when the name matches several
 * classes); uses_type / holds only towards page objects and API clients; never a self-edge; sorted by
 * (edge_kind, from, to).
 * @param {import('./model.js').ClassRow[]} classes
 * @param {{classId:number, baseName:string}[]} inherits
 * @param {{methodId:number, classId:number, names:Set<string>}[]} uses
 * @param {{classId:number, names:Set<string>}[]} holds
 */
function structuralEdges(classes, inherits, uses, holds) {
  /** @type {import('./model.js').EdgeRow[]} */
  const edges = [];
  /** @param {(c: import('./model.js').ClassRow) => boolean} pred */
  const byName = (pred) => {
    /** @type {Map<string, number[]>} */
    const map = new Map();
    for (const c of classes.filter(pred)) map.set(c.name, [...(map.get(c.name) ?? []), c.id]);
    return map;
  };
  const all = byName(() => true);
  const collaborators = byName((c) => c.kind === Kinds.PageObject || c.kind === Kinds.ApiClient);

  for (const { classId, baseName } of inherits) {
    const targets = (all.get(baseName) ?? []).filter((t) => t !== classId);
    if (targets.length === 0) continue;
    const confidence = targets.length === 1 ? 'exact' : 'ambiguous';
    for (const t of targets) edges.push({ fromKind: 'class', fromId: classId, toKind: 'class', toId: t, edgeKind: 'inherits', confidence });
  }
  for (const { methodId, classId, names } of uses) {
    /** @type {Map<number, boolean>} */
    const targets = new Map();
    for (const n of names) {
      const ids = (collaborators.get(n) ?? []).filter((id) => id !== classId);
      for (const id of ids) targets.set(id, (targets.get(id) ?? false) || ids.length > 1);
    }
    for (const [t, ambiguous] of [...targets].sort((a, b) => a[0] - b[0]))
      edges.push({ fromKind: 'method', fromId: methodId, toKind: 'class', toId: t, edgeKind: 'uses_type', confidence: ambiguous ? 'ambiguous' : 'exact' });
  }
  for (const { classId, names } of holds) {
    const targets = new Set();
    for (const n of names) for (const id of collaborators.get(n) ?? []) if (id !== classId) targets.add(id);
    for (const t of [...targets].sort((a, b) => a - b))
      edges.push({ fromKind: 'class', fromId: classId, toKind: 'class', toId: t, edgeKind: 'holds', confidence: 'exact' });
  }
  return edges.sort((a, b) => ordinal(a.edgeKind, b.edgeKind) || a.fromId - b.fromId || (a.toId ?? 0) - (b.toId ?? 0));
}

/** @param {Record<string,string>} meta @param {import('./model.js').DiagnosticRow[]} diagnostics @returns {import('./model.js').IndexResult} */
function emptyResult(meta, diagnostics) {
  return { meta, projects: [], classes: [], methods: [], stepDefinitions: [], features: [], scenarios: [], scenarioSteps: [],
    endpoints: [], edges: [], diagnostics, outcome: 'fatal' };
}

/** @param {string} file */
function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}
