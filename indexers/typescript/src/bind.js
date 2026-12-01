// @ts-check
import {
  CucumberExpression,
  ParameterType,
  ParameterTypeRegistry,
  RegularExpression,
} from '@cucumber/cucumber-expressions';

/**
 * Step binding with the official cucumber-expressions library — the matcher cucumber-js and playwright-bdd run.
 * Matching is keyword-agnostic and repository-wide (docs/schema.md), like the C# indexer.
 *
 * Two runtime facts the C# matcher does not share, kept here on purpose because the map should say what the
 * runner will do:
 * - a regex step definition is NOT implicitly anchored in cucumber-js (`/cart/` matches "the cart is empty");
 * - a custom `{type}` declared with defineParameterType binds only its own regexp. An undeclared one is
 *   registered as a non-empty lazy capture, which is what the C# matcher assumes for any custom type.
 * Where these differ from the consumers' matcher, `testatlas validate --contract` reports `binding_disagreement`.
 */

/**
 * @typedef {{ id:number, expression:string, expressionKind:string, flags:string, unsupported?:boolean }} BindableStep
 * @typedef {{ name:string, regexps:string[] }} CustomParameterType
 */

/**
 * @param {BindableStep[]} stepDefinitions in id order
 * @param {CustomParameterType[]} customTypes from defineParameterType calls
 * @returns {{ match:(text:string)=>number[], uncompilable:number[] }}
 */
export function createBinder(stepDefinitions, customTypes) {
  const registry = new ParameterTypeRegistry();
  for (const t of customTypes) {
    if (registry.lookupByTypeName(t.name)) continue;
    try {
      registry.defineParameterType(new ParameterType(t.name, t.regexps.map((r) => new RegExp(r)), String, (s) => s, false, false));
    } catch { /* a clashing or invalid declaration: leave it undeclared */ }
  }

  /** @type {{ id:number, matches:(text:string)=>boolean }[]} */
  const compiled = [];
  /** @type {number[]} */
  const uncompilable = [];

  for (const sd of stepDefinitions) {
    if (sd.unsupported) continue; // a syntax neither matcher reads: binding it as something else would mislead
    try {
      if (sd.expressionKind === 'regex') {
        const expr = new RegularExpression(new RegExp(sd.expression, sd.flags.replace(/[gy]/g, '')), registry);
        compiled.push({ id: sd.id, matches: (text) => expr.match(text) !== null });
      } else {
        const expr = cucumberExpression(sd.expression, registry);
        compiled.push({ id: sd.id, matches: (text) => expr.match(text) !== null });
      }
    } catch {
      uncompilable.push(sd.id);
    }
  }

  return {
    uncompilable,
    match: (text) => compiled.filter((c) => safeMatch(c, text)).map((c) => c.id),
  };
}

/**
 * Compile a cucumber expression, declaring any parameter type it names that the repository never defined
 * (cucumber-js would fail at run time; the map stays useful and matches what the C# consumers assume).
 * @param {string} expression @param {ParameterTypeRegistry} registry
 */
function cucumberExpression(expression, registry) {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      return new CucumberExpression(expression, registry);
    } catch (err) {
      const name = /** @type {any} */ (err)?.undefinedParameterTypeName;
      if (typeof name !== 'string' || registry.lookupByTypeName(name)) throw err;
      registry.defineParameterType(new ParameterType(name, [/.+?/], String, (s) => s, false, false));
    }
  }
  throw new Error(`too many undefined parameter types in '${expression}'`);
}

/** @param {{ matches:(text:string)=>boolean }} c @param {string} text */
function safeMatch(c, text) {
  try { return c.matches(text); } catch { return false; }
}
