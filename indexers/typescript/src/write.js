// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { CREATE_SQL, SCHEMA_VERSION } from './schema.js';

/**
 * The map's search tables are FTS5. Node's built-in SQLite has FTS5 from 22.16 and 24.0 (nodejs/node#57621); 22.13–22.15
 * and every 23.x lack it, as may a distribution's own build. Returns why the map cannot be written here, or null.
 * @returns {string|null}
 */
export function sqliteProblem() {
  try {
    const db = new DatabaseSync(':memory:');
    try { db.exec('CREATE VIRTUAL TABLE probe USING fts5(x)'); } finally { db.close(); }
    return null;
  } catch (err) {
    return `this Node.js (${process.version}) has a built-in SQLite without FTS5 (${/** @type {Error} */ (err).message}), ` +
      'which the map\'s search tables need. Use Node.js 22.16 or later in the 22 line, or 24 or later.';
  }
}

/**
 * Write an index result to a single SQLite map file (docs/schema.md). Atomic, like the C# writer: the map is
 * built in a sibling temp file and renamed over the target, so a consumer (the MCP server follows the file on
 * disk) never reads a half-written map.
 * @param {import('./model.js').IndexResult} result
 * @param {string} outputPath
 */
export function writeMap(result, outputPath) {
  const full = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const temp = path.join(path.dirname(full), `.${path.basename(full)}.${crypto.randomBytes(8).toString('hex')}.tmp`);
  try {
    writeTo(result, temp);
    fs.renameSync(temp, full);
  } finally {
    if (fs.existsSync(temp)) {
      try { fs.unlinkSync(temp); } catch { /* best effort */ }
    }
  }
}

/** @param {import('./model.js').IndexResult} r @param {string} dbPath */
function writeTo(r, dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('BEGIN');
    db.exec(CREATE_SQL);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);

    const meta = db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(r.meta)) meta.run(k, v);

    const projects = db.prepare('INSERT INTO projects(id, name, path, target_framework, kind) VALUES (?, ?, ?, ?, ?)');
    for (const p of r.projects) projects.run(p.id, p.name, p.path, p.targetFramework, p.kind);

    const classes = db.prepare(
      'INSERT INTO classes(id, project_id, name, namespace, base_type, kind, file_path, line_start, line_end) VALUES (?,?,?,?,?,?,?,?,?)');
    for (const c of r.classes)
      classes.run(c.id, c.projectId, c.name, c.namespace, c.baseType, c.kind, c.filePath, c.lineStart, c.lineEnd);

    const methods = db.prepare(
      'INSERT INTO methods(id, class_id, project_id, name, signature, visibility, kind, file_path, line_start, line_end) VALUES (?,?,?,?,?,?,?,?,?,?)');
    for (const m of r.methods)
      methods.run(m.id, m.classId, m.projectId, m.name, m.signature, m.visibility, m.kind, m.filePath, m.lineStart, m.lineEnd);

    const steps = db.prepare(
      'INSERT INTO step_definitions(id, method_id, class_id, project_id, keyword, expression, expression_kind, parameters, file_path, line_start) VALUES (?,?,?,?,?,?,?,?,?,?)');
    for (const s of r.stepDefinitions)
      steps.run(s.id, s.methodId, s.classId, s.projectId, s.keyword, s.expression, s.expressionKind, s.parameters, s.filePath, s.lineStart);

    const features = db.prepare('INSERT INTO features(id, project_id, name, description, tags, file_path) VALUES (?,?,?,?,?,?)');
    for (const f of r.features) features.run(f.id, f.projectId, f.name, f.description, f.tags, f.filePath);

    const scenarios = db.prepare(
      'INSERT INTO scenarios(id, feature_id, project_id, name, kind, tags, example_row_count, file_path, line_start) VALUES (?,?,?,?,?,?,?,?,?)');
    for (const s of r.scenarios)
      scenarios.run(s.id, s.featureId, s.projectId, s.name, s.kind, s.tags, s.exampleRowCount, s.filePath, s.lineStart);

    const scenarioSteps = db.prepare(
      'INSERT INTO scenario_steps(id, scenario_id, project_id, keyword, text, ordinal, has_docstring, has_table, file_path, line_start) VALUES (?,?,?,?,?,?,?,?,?,?)');
    for (const s of r.scenarioSteps)
      scenarioSteps.run(s.id, s.scenarioId, s.projectId, s.keyword, s.text, s.ordinal, s.hasDocString ? 1 : 0, s.hasDataTable ? 1 : 0, s.filePath, s.lineStart);

    const endpoints = db.prepare('INSERT INTO endpoints(id, verb, route, path, target_api) VALUES (?,?,?,?,?)');
    for (const e of r.endpoints) endpoints.run(e.id, e.verb, e.route, null, null);

    const edges = db.prepare('INSERT INTO edges(id, from_kind, from_id, to_kind, to_id, edge_kind, confidence) VALUES (?,?,?,?,?,?,?)');
    let edgeId = 0;
    for (const e of r.edges) edges.run(++edgeId, e.fromKind, e.fromId, e.toKind, e.toId, e.edgeKind, e.confidence);

    const diags = db.prepare('INSERT INTO diagnostics(severity, code, message, location) VALUES (?,?,?,?)');
    for (const d of r.diagnostics) diags.run(d.severity, d.code, d.message, d.location);

    // FTS mirrors (docs/schema.md): rowid = step definition / scenario id.
    const methodName = new Map(r.methods.map((m) => [m.id, m.name]));
    const className = new Map(r.classes.map((c) => [c.id, c.name]));
    const searchSteps = db.prepare('INSERT INTO search_steps(rowid, expression, method_name, class_name) VALUES (?,?,?,?)');
    for (const s of r.stepDefinitions)
      searchSteps.run(s.id, s.expression, methodName.get(s.methodId) ?? '', className.get(s.classId) ?? '');

    const featureName = new Map(r.features.map((f) => [f.id, f.name]));
    /** @type {Map<number, {ordinal:number,text:string}[]>} */
    const stepsByScenario = new Map();
    for (const s of r.scenarioSteps) {
      const list = stepsByScenario.get(s.scenarioId) ?? [];
      list.push(s);
      stepsByScenario.set(s.scenarioId, list);
    }
    const searchScenarios = db.prepare(
      'INSERT INTO search_scenarios(rowid, feature_name, scenario_name, step_text, tags) VALUES (?,?,?,?,?)');
    for (const s of r.scenarios) {
      const text = (stepsByScenario.get(s.id) ?? []).sort((a, b) => a.ordinal - b.ordinal).map((x) => x.text).join(' ');
      searchScenarios.run(s.id, featureName.get(s.featureId) ?? '', s.name, text, s.tags ?? '');
    }

    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* no open transaction */ }
    throw err;
  } finally {
    db.close();
  }
}
