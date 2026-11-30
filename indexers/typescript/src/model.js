// @ts-check
// Row shapes, one per table in docs/schema.md. Plain objects; the writer maps them 1:1 to columns.

/**
 * @typedef {{ id:number, name:string, path:string, targetFramework:string|null, kind:string }} ProjectRow
 * @typedef {{ id:number, projectId:number, name:string, namespace:string, baseType:string|null, kind:string,
 *             filePath:string, lineStart:number, lineEnd:number }} ClassRow
 * @typedef {{ id:number, classId:number, projectId:number, name:string, signature:string, visibility:string, kind:string,
 *             filePath:string, lineStart:number, lineEnd:number }} MethodRow
 * @typedef {{ id:number, methodId:number, classId:number, projectId:number, keyword:string, expression:string,
 *             expressionKind:string, parameters:string, filePath:string, lineStart:number }} StepDefinitionRow
 * @typedef {{ id:number, projectId:number, name:string, description:string, tags:string, filePath:string }} FeatureRow
 * @typedef {{ id:number, featureId:number, projectId:number, name:string, kind:string, tags:string, exampleRowCount:number,
 *             filePath:string, lineStart:number }} ScenarioRow
 * @typedef {{ id:number, scenarioId:number, projectId:number, keyword:string, text:string, ordinal:number,
 *             hasDocString:boolean, hasDataTable:boolean, filePath:string, lineStart:number }} ScenarioStepRow
 * @typedef {{ id:number, verb:string, route:string }} EndpointRow
 * @typedef {{ fromKind:string, fromId:number, toKind:string, toId:number|null, edgeKind:string, confidence:string }} EdgeRow
 * @typedef {{ severity:'warning'|'error', code:string, message:string, location:string|null }} DiagnosticRow
 * @typedef {{ meta: Record<string,string>, projects:ProjectRow[], classes:ClassRow[], methods:MethodRow[],
 *             stepDefinitions:StepDefinitionRow[], features:FeatureRow[], scenarios:ScenarioRow[],
 *             scenarioSteps:ScenarioStepRow[], endpoints:EndpointRow[], edges:EdgeRow[], diagnostics:DiagnosticRow[],
 *             outcome:'success'|'warnings'|'fatal' }} IndexResult
 */

/** Ordinal string comparison (UTF-16 code units) — the same order as .NET's StringComparer.Ordinal. */
export function ordinal(/** @type {string} */ a, /** @type {string} */ b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export {};
