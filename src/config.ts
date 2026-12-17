import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import esquery, { type Query } from "esquery";
import {
  isRuleId,
  rules,
  selectorRuleIds,
  type RuleId,
  type Selector,
  type SelectorRuleId,
  type Severity,
} from "./rules";

/** A parsed selector of a selector rule, with the message reported where it matches. */
export interface RuleQuery {
  readonly rule: SelectorRuleId;
  readonly message: string;
  readonly query: Query;
}

/** A validated config with every default filled in. */
export interface Policy {
  readonly severity: (rule: RuleId) => Severity;
  readonly consoleMessage: string;
  /** The consumer's selectors, which the oxlint plugin reports under restricted-syntax. */
  readonly restrictedSyntax: readonly Selector[];
  /** The selectors of every selector rule the policy turns on, the consumer's first. */
  readonly queriesFor: (type: string) => readonly RuleQuery[];
}

const configFileName = "svelte-policy.json";

/** The built-in selectors, parsed once. */
const builtInQueries: readonly RuleQuery[] = selectorRuleIds.flatMap((rule) =>
  rules[rule].selectors.map(({ selector, message }) => ({
    rule,
    message,
    query: esquery.parse(selector),
  })),
);

/** A necessary condition for a match. Unconstrained selectors must run on every node. */
function nodeTypes(query: Query): string[] | undefined {
  switch (query.type) {
    case "identifier":
      return [query.value.toLowerCase()];
    case "child":
    case "descendant":
      return nodeTypes(query.right);
    case "compound":
      for (const part of query.selectors) {
        const types = nodeTypes(part);
        if (types) return types;
      }
      return undefined;
    case "matches": {
      const alternatives = query.selectors.map(nodeTypes);
      return alternatives.every((types) => types !== undefined) ? alternatives.flat() : undefined;
    }
  }
}

function indexQueries(queries: readonly RuleQuery[]) {
  const buckets = new Map<string, RuleQuery[]>();
  const all: RuleQuery[] = [];
  for (const entry of queries) {
    const types = nodeTypes(entry.query);
    if (!types) {
      // Preserve config order even when typed and wildcard selectors are interleaved.
      all.push(entry);
      for (const bucket of buckets.values()) bucket.push(entry);
      continue;
    }
    for (const type of new Set(types)) {
      const bucket = buckets.get(type) ?? [...all];
      bucket.push(entry);
      buckets.set(type, bucket);
    }
  }
  return (type: string) => buckets.get(type.toLowerCase()) ?? all;
}

const severities: readonly unknown[] = ["off", "warn", "error"] satisfies Severity[];

function isSeverity(value: unknown): value is Severity {
  return severities.includes(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMessage(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Validate a parsed config and fill in the defaults. `source` names the config in errors. */
export function resolvePolicy(config: unknown, source: string): Policy {
  const invalid = (problem: string) => new Error(`${source}: ${problem}`);
  if (!isObject(config)) throw invalid("expected a JSON object.");
  for (const key of Object.keys(config)) {
    if (key !== "rules" && key !== "restrictedSyntax") {
      throw invalid(`unknown key "${key}"; expected "rules" or "restrictedSyntax".`);
    }
  }

  const { rules: settings = {}, restrictedSyntax = [] } = config;
  const overrides = new Map<RuleId, Severity>();
  let consoleMessage: string = rules["no-console"].message;
  if (!isObject(settings)) throw invalid('"rules" must be an object.');
  for (const [id, setting] of Object.entries(settings)) {
    if (!isRuleId(id)) throw invalid(`unknown rule "${id}".`);
    if (isSeverity(setting)) {
      overrides.set(id, setting);
    } else if (
      id === "no-console" &&
      isObject(setting) &&
      hasExactKeys(setting, ["severity", "message"]) &&
      isSeverity(setting.severity) &&
      isMessage(setting.message)
    ) {
      overrides.set(id, setting.severity);
      consoleMessage = setting.message;
    } else {
      throw invalid(
        id === "no-console"
          ? `rules["no-console"] must be "off", "warn", "error", or { "severity", "message" }.`
          : `rules["${id}"] must be "off", "warn", or "error".`,
      );
    }
  }

  if (!Array.isArray(restrictedSyntax)) throw invalid('"restrictedSyntax" must be an array.');
  const selectors = restrictedSyntax.map((entry: unknown, index): Selector => {
    if (
      !isObject(entry) ||
      !hasExactKeys(entry, ["selector", "message"]) ||
      !isMessage(entry.selector) ||
      !isMessage(entry.message)
    ) {
      throw invalid(
        `restrictedSyntax[${index}] must be { "selector", "message" } with non-empty strings.`,
      );
    }
    return { selector: entry.selector, message: entry.message };
  });
  const consumerQueries = selectors.map(({ selector, message }, index): RuleQuery => {
    try {
      return { rule: "restricted-syntax", message, query: esquery.parse(selector) };
    } catch (error) {
      throw invalid(`restrictedSyntax[${index}].selector does not parse: ${messageOf(error)}`);
    }
  });

  const severity = (rule: RuleId) => overrides.get(rule) ?? rules[rule].severity;
  return {
    severity,
    consoleMessage,
    restrictedSyntax: selectors,
    queriesFor: indexQueries(
      [...consumerQueries, ...builtInQueries].filter(({ rule }) => severity(rule) !== "off"),
    ),
  };
}

const defaultPolicy = resolvePolicy({}, "defaults");

interface CachedPolicy {
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly size: bigint;
  readonly policy: Policy;
}
const policiesByFile = new Map<string, CachedPolicy>();

export function clearConfigCache(): void {
  policiesByFile.clear();
}

/** Recheck ancestors so newly created or deleted configs change the nearest match immediately. */
export function policyFor(directory: string): Policy {
  for (let current = resolve(directory); ; current = dirname(current)) {
    const file = join(current, configFileName);
    const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
    if (stat) {
      const { mtimeNs, ctimeNs, size } = stat;
      const cached = policiesByFile.get(file);
      if (cached?.mtimeNs === mtimeNs && cached.ctimeNs === ctimeNs && cached.size === size) {
        return cached.policy;
      }
      const policy = policyFromFile(file);
      policiesByFile.set(file, { mtimeNs, ctimeNs, size, policy });
      return policy;
    }
    policiesByFile.delete(file);
    if (dirname(current) === current) return defaultPolicy;
  }
}

function policyFromFile(file: string): Policy {
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file}: ${messageOf(error)}`);
  }
  return resolvePolicy(config, file);
}
