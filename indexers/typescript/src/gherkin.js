// @ts-check
import { AstBuilder, GherkinClassicTokenMatcher, Parser, dialects } from '@cucumber/gherkin';
import { IdGenerator } from '@cucumber/messages';

/**
 * @typedef {{ keyword:string, text:string, hasDocString:boolean, hasDataTable:boolean, line:number }} ParsedStep
 * @typedef {{ name:string, kind:'scenario'|'scenario_outline', ownTags:string[], exampleRowCount:number, line:number,
 *             steps:ParsedStep[] }} ParsedScenario
 * @typedef {{ name:string, description:string, tags:string[], scenarios:ParsedScenario[] }} ParsedFeature
 */

/**
 * Parse a .feature file with the official Cucumber parser, shaped exactly as the C# indexer's
 * GherkinFeatureParser: scenarios inside a Rule are included, Background steps are not a scenario, an outline is
 * a scenario with Examples and counts their body rows, and step keywords are trimmed. Returns null on a parse
 * failure — the Gherkin layer is optional and never breaks indexing (spec G4); the caller records a diagnostic.
 * @param {string} content
 * @returns {ParsedFeature|null}
 */
export function parseFeature(content) {
  const parsed = parseWith(content, 'en');
  if (parsed) return parsed;
  // A `# language:` header is read by the parser itself. Without one, the language may live in the runner's
  // config (playwright-bdd `language: 'ru'`, reqnroll.json): try the dialects whose Feature keyword opens the file.
  // A file that opens with an English Feature keyword and still fails is genuinely broken: re-reading it in a
  // dialect that shares the keyword (en-Scouse) would only turn its errors into description text.
  const keyword = /^\s*([^#@\s][^:\n]*):/m.exec(content)?.[1]?.trim();
  if (!keyword || dialects.en.feature.includes(keyword)) return null;
  for (const [language, dialect] of Object.entries(dialects)) {
    if (language === 'en' || !dialect.feature.includes(keyword)) continue;
    const other = parseWith(content, language);
    if (other) return other;
  }
  return null;
}

/** @param {string} content @param {string} language @returns {ParsedFeature|null} */
function parseWith(content, language) {
  try {
    const parser = new Parser(new AstBuilder(IdGenerator.incrementing()), new GherkinClassicTokenMatcher(language));
    const doc = parser.parse(content);
    const feature = doc.feature;
    if (!feature) return null;
    /** @type {ParsedScenario[]} */
    const scenarios = [];
    collect(feature.children, scenarios);
    return {
      name: feature.name ?? '',
      description: feature.description ?? '',
      tags: feature.tags.map((t) => t.name),
      scenarios,
    };
  } catch {
    return null;
  }
}

/** @param {readonly any[]} children @param {ParsedScenario[]} into */
function collect(children, into) {
  for (const child of children) {
    if (child.scenario) into.push(toScenario(child.scenario));
    else if (child.rule) collect(child.rule.children, into);
    // child.background: shared setup, not a scenario.
  }
}

/** @param {any} sc @returns {ParsedScenario} */
function toScenario(sc) {
  const examples = sc.examples ?? [];
  return {
    name: sc.name ?? '',
    kind: examples.length > 0 ? 'scenario_outline' : 'scenario',
    ownTags: sc.tags.map((/** @type {{name:string}} */ t) => t.name),
    exampleRowCount: examples.reduce((/** @type {number} */ n, /** @type {any} */ e) => n + (e.tableBody?.length ?? 0), 0),
    line: sc.location.line,
    steps: sc.steps.map((/** @type {any} */ st) => ({
      keyword: (st.keyword ?? '').trim(),
      text: st.text ?? '',
      hasDocString: !!st.docString,
      hasDataTable: !!st.dataTable,
      line: st.location.line,
    })),
  };
}
