// @ts-check
import { Kinds } from './schema.js';

/**
 * Classifier options (spec §8). The suffix lists are the C# defaults; the marker type names are the TypeScript
 * stacks' equivalents of the C# sets: Playwright / Puppeteer / selenium-webdriver / WebdriverIO for UI, and
 * Playwright's APIRequestContext / axios / supertest / got / ky for HTTP.
 */
export const DEFAULT_OPTIONS = Object.freeze({
  pageObjectSuffixes: ['Page', 'PageObject', 'Screen', 'Component'],
  apiClientSuffixes: ['Client', 'Api', 'Service', 'Endpoint'],
  uiMarkerTypes: ['Page', 'Locator', 'FrameLocator', 'Frame', 'BrowserContext', 'ElementHandle',
    'WebDriver', 'WebElement', 'By', 'ChainablePromiseElement'],
  apiMarkerTypes: ['APIRequestContext', 'AxiosInstance', 'AxiosStatic', 'SuperTest', 'SuperAgentTest', 'Got', 'KyInstance'],
});

/**
 * The syntactic signals for one class — the same fields as the C# ClassFacts record, so the rules below are a
 * line-for-line port of Classifier.ClassifyClass (spec §6).
 * @typedef {{ name:string, baseTypeName:string|null, methodCount:number, stepMethodCount:number, testMethodCount:number,
 *   hookMethodCount:number, instanceMemberCount:number, uiReferencingMembers:number, apiReferencingMembers:number,
 *   referencesUiType:boolean, referencesApiType:boolean, holdsOrConstructsApiMarker:boolean,
 *   constructedTypeNames:string[], isStatic:boolean }} ClassFacts
 */

/**
 * @param {ClassFacts} f
 * @param {typeof DEFAULT_OPTIONS} opts
 * @param {(name: string|null) => string|null} kindOf resolves a class name to an already-assigned kind
 * @returns {string}
 */
export function classifyClass(f, opts, kindOf) {
  try {
    if (f.stepMethodCount >= 1) return Kinds.StepClass;

    const baseKind = kindOf(f.baseTypeName);
    if (baseKind === Kinds.PageObject) return Kinds.PageObject;
    if (baseKind === Kinds.ApiClient) return Kinds.ApiClient;

    if (!f.isStatic) {
      if (f.instanceMemberCount > 0 && f.uiReferencingMembers * 2 >= f.instanceMemberCount) return Kinds.PageObject;
      if (hasSuffix(f.name, opts.pageObjectSuffixes) && f.referencesUiType) return Kinds.PageObject;

      if (f.methodCount > 0 && f.apiReferencingMembers * 2 >= f.methodCount) return Kinds.ApiClient;
      if (f.holdsOrConstructsApiMarker) return Kinds.ApiClient;
      if (hasSuffix(f.name, opts.apiClientSuffixes) && f.referencesApiType) return Kinds.ApiClient;
      if (hasSuffix(f.name, opts.apiClientSuffixes) && f.constructedTypeNames.some((n) => kindOf(n) === Kinds.ApiClient))
        return Kinds.ApiClient;
    }

    if (f.testMethodCount >= 1) return Kinds.TestClass;
    if (f.hookMethodCount >= 1) return Kinds.HookClass;
    return Kinds.Other;
  } catch {
    return Kinds.Other;
  }
}

/**
 * @param {{ isStep:boolean, isHook:boolean, isTest:boolean }} m
 * @param {string} classKind
 */
export function classifyMethod(m, classKind) {
  if (m.isStep) return Kinds.StepDefinitionMethod;
  if (m.isHook) return Kinds.HookMethod;
  if (m.isTest) return Kinds.TestMethod;
  switch (classKind) {
    case Kinds.PageObject: return Kinds.PageObjectMethod;
    case Kinds.ApiClient: return Kinds.ApiMethod;
    case Kinds.Helper: return Kinds.HelperMethod;
    default: return Kinds.Other;
  }
}

/** Project kind from its class kinds (spec §5.1). @param {{kind:string}[]} classes */
export function summariseProject(classes) {
  if (classes.length === 0) return Kinds.Other;
  if (classes.some((c) => c.kind === Kinds.StepClass)) return Kinds.BddTests;
  if (classes.some((c) => c.kind === Kinds.TestClass)) return Kinds.UnitTests;
  return Kinds.SharedLibrary;
}

/** @param {string} name @param {readonly string[]} suffixes */
function hasSuffix(name, suffixes) {
  return suffixes.some((s) => name.endsWith(s));
}
