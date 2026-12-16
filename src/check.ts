import esquery from "esquery";
import type {
  ArrowFunctionExpression,
  AssignmentExpression,
  CallExpression,
  Expression,
  FunctionExpression,
  Identifier,
  MemberExpression,
  Node,
  Super,
  UpdateExpression,
} from "estree";
import { compile, parse, type AST, type CompileError } from "svelte/compiler";
import { walk } from "zimmerframe";
import { coveredByEarlierBranch } from "./conditions";
import type { Policy } from "./config";
import type { RuleId } from "./rules";
import {
  buildScopes,
  isReference,
  isTypeOnly,
  patternNames,
  type Scope,
  type Scopes,
} from "./scope";
import { replacements, runtimeWarnings } from "./svelte-codes";
import type { Diagnostic } from "./types";

interface Range {
  readonly start: number;
  readonly end: number;
}

type Reporter = (node: { readonly start: number }, rule: RuleId, message: string) => void;

/** Check one component against a policy. Diagnostics are sorted by source position. */
export function check(source: string, filename: string, policy: Policy): Diagnostic[] {
  const found: { readonly offset: number; readonly diagnostic: Diagnostic }[] = [];
  const add = (offset: number, rule: string, message: string, severity: Diagnostic["severity"]) => {
    const before = source.slice(0, offset);
    const line = before.split("\n").length;
    const column = offset - before.lastIndexOf("\n");
    found.push({ offset, diagnostic: { filename, line, column, rule, message, severity } });
  };
  const report: Reporter = (node, rule, message) => {
    const severity = policy.severity(rule);
    if (severity !== "off") {
      add(node.start, rule, message, severity === "warn" ? "warning" : "error");
    }
  };

  let root: AST.Root | undefined;
  try {
    root = parse(source, { modern: true, filename });
  } catch (error) {
    if (!isCompileError(error)) throw error;
    add(error.position?.[0] ?? 0, error.code, error.message, "error");
  }
  if (root) {
    if (policy.severity("no-unused-svelte-ignore") !== "off") {
      checkIgnores(root, source, filename, report);
    }
    checkTree(root, policy, report);
  }
  return found.sort((a, b) => a.offset - b.offset).map(({ diagnostic }) => diagnostic);
}

function isCompileError(error: unknown): error is CompileError {
  return error instanceof Error && error.name === "CompileError";
}

const suppressionPrefix = /^\s*svelte-ignore(?=\s|$)/;

/**
 * The codes a svelte-ignore comment names, read the way Svelte reads them: in runes mode a
 * comma-separated list followed by prose, otherwise every word. Text from `(` on is a reason.
 */
function suppressedCodes(text: string, runes: boolean): string[] {
  const list = text.replace(suppressionPrefix, "").split("(")[0] ?? "";
  if (!runes) return list.match(/[\w$-]+/g) ?? [];
  const codes: string[] = [];
  for (const [, code = "", comma] of list.matchAll(/([\w$-]+)(,)?/g)) {
    codes.push(code);
    if (!comma) break;
  }
  return codes;
}

/**
 * The warning codes a code named in a svelte-ignore comment suppresses: in runes mode only that
 * exact code, otherwise also its Svelte 5 replacement.
 */
function suppressedWarnings(code: string, runes: boolean): readonly string[] {
  return runes ? [code] : [code, replacements.get(code) ?? code.replaceAll("-", "_")];
}

/** Either mode reads at least one code from a comment with at least one word. */
function namesCode(text: string): boolean {
  return suppressedCodes(text, false).length > 0;
}

interface Suppression {
  readonly comment: Range;
  readonly text: string;
  /** The node the comment applies to; undefined when nothing follows it. */
  readonly target: Range | undefined;
}

/**
 * no-unused-svelte-ignore. Blank every svelte-ignore comment, compile, and report each code with
 * no matching warning inside the comment's target. A runtime-only code counts as used wherever
 * the comment has a target. The compile leaves `runes` unset, so the compiler infers the mode and
 * legacy components are checked too.
 */
function checkIgnores(root: AST.Root, source: string, filename: string, report: Reporter): void {
  const suppressions: Suppression[] = [];
  const commented = new Map<number, Range>();
  walk<AST.SvelteNode, null>(root, null, {
    StyleSheet() {},
    _(node, { path, next }) {
      if ("leadingComments" in node) {
        for (const comment of node.leadingComments ?? []) commented.set(comment.start, node);
      }
      const parent = path.at(-1);
      if (
        node.type === "Comment" &&
        parent?.type === "Fragment" &&
        suppressionPrefix.test(node.data)
      ) {
        const siblings = parent.nodes.slice(parent.nodes.indexOf(node) + 1);
        const target = siblings.find(
          (sibling) => sibling.type !== "Comment" && sibling.type !== "Text",
        );
        suppressions.push({ comment: node, text: node.data, target });
      }
      next();
    },
  });
  for (const comment of root.comments) {
    if (suppressionPrefix.test(comment.value)) {
      suppressions.push({ comment, text: comment.value, target: commented.get(comment.start) });
    }
  }

  for (const { comment, text } of suppressions) {
    if (!namesCode(text)) {
      report(
        comment,
        "no-unused-svelte-ignore",
        "Name the warning code this svelte-ignore suppresses.",
      );
    }
  }
  if (!suppressions.some(({ text }) => namesCode(text))) return;

  let unsuppressed = source;
  for (const { comment } of suppressions) {
    unsuppressed =
      unsuppressed.slice(0, comment.start) +
      source.slice(comment.start, comment.end).replace(/[^\n]/g, " ") +
      unsuppressed.slice(comment.end);
  }
  let result: ReturnType<typeof compile>;
  try {
    result = compile(unsuppressed, {
      filename,
      generate: false,
      // Older Svelte peers reject this flag. Both a renderer module and a null opt-out need it.
      experimental:
        root.options?.customRenderer !== undefined ? { customRenderer: true } : undefined,
    });
  } catch (error) {
    // svelte-check reports compiler errors; there is nothing to compare against.
    if (isCompileError(error)) return;
    throw error;
  }
  const { runes } = result.metadata;
  for (const { comment, text, target } of suppressions) {
    for (const code of suppressedCodes(text, runes)) {
      const suppressed = suppressedWarnings(code, runes);
      const used =
        target !== undefined &&
        (suppressed.some((warning) => runtimeWarnings.has(warning)) ||
          result.warnings.some(
            (warning) =>
              suppressed.includes(warning.code) &&
              warning.start !== undefined &&
              warning.start.character >= target.start &&
              warning.start.character < target.end,
          ));
      if (!used) {
        report(comment, "no-unused-svelte-ignore", `Remove the unused svelte-ignore for ${code}.`);
      }
    }
  }
}

const domMethods: ReadonlySet<string> = new Set([
  "appendChild",
  "insertBefore",
  "normalize",
  "removeChild",
  "replaceChild",
  "after",
  "append",
  "before",
  "insertAdjacentElement",
  "insertAdjacentHTML",
  "insertAdjacentText",
  "prepend",
  "remove",
  "replaceChildren",
  "replaceWith",
]);
const domProperties: ReadonlySet<string> = new Set([
  "textContent",
  "innerHTML",
  "outerHTML",
  "innerText",
  "outerText",
]);
const timerFunctions: ReadonlySet<string> = new Set(["setTimeout", "setInterval", "execScript"]);
const globalObjects: ReadonlySet<string> = new Set(["window", "globalThis", "self", "global"]);
const specialElements: ReadonlySet<string> = new Set([
  "head",
  "body",
  "window",
  "document",
  "element",
  "options",
]);
const objectLiterals: ReadonlySet<string> = new Set([
  "ObjectExpression",
  "ArrayExpression",
  "ArrowFunctionExpression",
  "FunctionExpression",
  "ClassExpression",
]);
/** Elements on which Svelte treats an `on*` attribute as an event handler. */
const eventTargets: ReadonlySet<string> = new Set([
  "RegularElement",
  "SvelteElement",
  "SvelteWindow",
  "SvelteDocument",
  "SvelteBody",
]);

/** ECMAScript globals that read nothing from the environment, so a value from them renders the same anywhere. */
const pureGlobals: ReadonlySet<string> = new Set([
  "undefined",
  "NaN",
  "Infinity",
  "Math",
  "JSON",
  "Number",
  "String",
  "Boolean",
  "Array",
  "Object",
]);

interface DomUse {
  readonly node: MemberExpression;
  readonly name: string;
  readonly owner: Scope | undefined;
}

/** A listener or interval that an effect or onMount callback starts without a cleanup function. */
interface Registration {
  readonly node: CallExpression;
  /** For a listener: the identifier the target is reached from, and the listener's fingerprint. */
  readonly listener?: {
    readonly target: Identifier;
    readonly owner: Scope | undefined;
    readonly fingerprint: string;
  };
}

/** One walk over scripts and template; every rule except no-unused-svelte-ignore reports from here. */
function checkTree(root: AST.Root, policy: Policy, report: Reporter): void {
  const scopes = buildScopes(root);
  const bound = new Map<string, Set<Scope | undefined>>();
  const domUses: DomUse[] = [];
  const instance = root.instance ? scopes.of(root.instance.content) : undefined;
  const states = stateNames(root);
  const isState = (node: Node, name: string) =>
    states.has(name) && instance !== undefined && scopes.of(node).owner(name) === instance;
  const onMounts = onMountImports(root, scopes);
  const registrations: Registration[] = [];
  const removedListeners = new Set<string>();
  let clearsInterval = false;

  walk<AST.SvelteNode, null>(root, null, {
    StyleSheet() {},
    _(node, { path, next }) {
      // A fragment has no position to report at.
      if (policy.queries.length > 0 && "start" in node) {
        const ancestry = path.toReversed();
        for (const { rule, message, query } of policy.queries) {
          if (esquery.matches(node, query, ancestry)) report(node, rule, message);
        }
      }

      switch (node.type) {
        case "HtmlTag":
          report(node, "no-at-html-tags", "Render text or a Svelte component instead of raw HTML.");
          break;
        case "DebugTag":
          report(node, "no-at-debug-tags", "Remove debugging tags before shipping.");
          break;
        case "EachBlock":
          if (!node.key) {
            if (node.context) report(node, "require-each-key", "Give each block a stable key.");
          } else if (!keyReferencesItem(node.key, scopes)) {
            report(
              node.key,
              "valid-each-key",
              "The key must reference this block's item or index.",
            );
          }
          break;
        case "IfBlock":
          if (node.elseif && coveredByEarlierBranch(node, path)) {
            report(
              node.test,
              "no-dupe-else-if-blocks",
              "This condition is already covered by an earlier branch.",
            );
          }
          break;
        case "ExpressionTag":
          if (
            isInterpolated(path.at(-1)) &&
            objectLiterals.has(withoutTypeScript(node.expression).type)
          ) {
            report(
              node,
              "no-object-in-text-mustaches",
              "Interpolate a display value instead of an object or function.",
            );
          }
          break;
        case "RegularElement":
          if (specialElements.has(node.name)) {
            report(
              node,
              "no-raw-special-elements",
              `Use <svelte:${node.name}> for this special element.`,
            );
          }
          break;
        case "MemberExpression": {
          const object = withoutTypeScript(node.object);
          if (object.type !== "Identifier") break;
          const name = propertyName(node);
          const owner = scopes.of(object).owner(object.name);
          if (
            object.name === "console" &&
            owner === undefined &&
            name !== "warn" &&
            name !== "error"
          ) {
            report(node, "no-console", policy.consoleMessage);
          }
          const { use, used } = userOf(node, path);
          if (
            name !== undefined &&
            ((use?.type === "CallExpression" && use.callee === used && domMethods.has(name)) ||
              (use?.type === "AssignmentExpression" &&
                use.left === used &&
                domProperties.has(name)))
          ) {
            domUses.push({ node, name: object.name, owner });
          }
          break;
        }
        case "CallExpression":
        case "NewExpression": {
          const callee = withoutTypeScript(node.callee);
          if (
            callee.type === "Identifier" &&
            callee.name === "Function" &&
            !scopes.of(callee).owner("Function")
          ) {
            report(node, "no-new-func", "Do not construct code from strings.");
          }
          if (node.type !== "CallExpression") break;
          if (isGlobalCall(callee, timerFunctions, scopes) && isCodeString(node.arguments[0])) {
            report(node, "no-implied-eval", "Pass a callback instead of a code string.");
          }

          const rune = runeName(callee);
          const [argument] = node.arguments;
          if (rune === "$derived" || rune === "$derived.by") {
            const evaluated = rune === "$derived" ? argument : functionBody(argument);
            for (const write of stateWrites(evaluated, isState)) {
              report(
                write,
                "no-state-mutation-in-derived",
                "Svelte throws when state is updated inside $derived.",
              );
            }
          }
          if (
            rune === "$effect" ||
            rune === "$effect.pre" ||
            (callee.type === "Identifier" &&
              onMounts.has(callee.name) &&
              onMounts.get(callee.name) === scopes.of(callee).owner(callee.name))
          ) {
            registrations.push(...uncleanedRegistrations(argument, scopes));
          }

          const name =
            callee.type === "Identifier"
              ? callee.name
              : callee.type === "MemberExpression"
                ? propertyName(callee)
                : undefined;
          if (name === "removeEventListener" && node.arguments[1]) {
            removedListeners.add(fingerprint(node.arguments[1]));
          }
          if (name === "clearInterval") clearsInterval = true;
          break;
        }
      }

      // Element-like nodes are the ones with both attributes and children.
      if ("attributes" in node && "fragment" in node) checkElement(node, scopes, bound, report);
      next();
    },
  });

  for (const use of domUses) {
    if (bound.get(use.name)?.has(use.owner)) {
      report(
        use.node,
        "no-dom-manipulating",
        "Let Svelte update bound elements instead of changing their DOM structure or text directly.",
      );
    }
  }

  for (const { node, listener } of registrations) {
    if (listener === undefined) {
      if (!clearsInterval) {
        report(
          node,
          "require-effect-cleanup",
          "Return a cleanup function that clears this interval.",
        );
      }
    } else if (
      !removedListeners.has(listener.fingerprint) &&
      !bound.get(listener.target.name)?.has(listener.owner)
    ) {
      report(
        node,
        "require-effect-cleanup",
        "Return a cleanup function that removes this listener.",
      );
    }
  }

  if (instance !== undefined) {
    const isDerivable = (value: Expression, state: string) =>
      derivable(value, state, scopes, instance, bound);
    for (const statement of root.instance?.content.body ?? []) {
      const state = derivedByEffect(statement, isState, isDerivable);
      if (state !== undefined) {
        report(
          statement,
          "prefer-derived",
          `Declare ${state} with $derived instead of setting it in an effect.`,
        );
      }
    }
  }
}

/** A rune's name, such as `$effect` or `$derived.by`. Svelte reserves `$` names, so none is shadowed. */
function runeName(callee: Expression | Super): string | undefined {
  if (callee.type === "Identifier") return callee.name.startsWith("$") ? callee.name : undefined;
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object.type === "Identifier" &&
    callee.object.name.startsWith("$") &&
    callee.property.type === "Identifier"
  ) {
    return `${callee.object.name}.${callee.property.name}`;
  }
  return undefined;
}

/** Names the instance script's top level declares with `let name = $state(...)` or `$state.raw(...)`. */
function stateNames(root: AST.Root): Set<string> {
  const names = new Set<string>();
  for (const statement of root.instance?.content.body ?? []) {
    if (statement.type !== "VariableDeclaration" || statement.kind !== "let") continue;
    for (const { id, init } of statement.declarations) {
      const rune = init?.type === "CallExpression" ? runeName(init.callee) : undefined;
      if (id.type === "Identifier" && (rune === "$state" || rune === "$state.raw")) {
        names.add(id.name);
      }
    }
  }
  return names;
}

/** The local names of `onMount` imported from "svelte", with the scope that declares each. */
function onMountImports(root: AST.Root, scopes: Scopes): Map<string, Scope> {
  const names = new Map<string, Scope>();
  for (const script of [root.module, root.instance]) {
    for (const statement of script?.content.body ?? []) {
      if (statement.type !== "ImportDeclaration" || statement.source.value !== "svelte") continue;
      for (const specifier of statement.specifiers) {
        if (
          specifier.type === "ImportSpecifier" &&
          (specifier.imported.type === "Identifier"
            ? specifier.imported.name
            : specifier.imported.value) === "onMount"
        ) {
          names.set(specifier.local.name, scopes.of(statement));
        }
      }
    }
  }
  return names;
}

type FunctionNode = FunctionExpression | ArrowFunctionExpression;

function isFunctionNode(node: Node | undefined): node is FunctionNode {
  return node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression";
}

/** The body of a function argument, which `$derived.by` runs. */
function functionBody(node: Node | undefined): Node | undefined {
  return isFunctionNode(node) ? node.body : undefined;
}

/** Calls `visit` on each node that runs when `node` is evaluated, skipping functions and classes. */
function eachEvaluated(node: Node | undefined, visit: (node: AST.SvelteNode) => void): void {
  if (node === undefined) return;
  walk<AST.SvelteNode, null>(node as AST.SvelteNode, null, {
    _(child, { next }) {
      if (
        child.type === "ArrowFunctionExpression" ||
        child.type === "FunctionExpression" ||
        child.type === "FunctionDeclaration" ||
        child.type === "ClassExpression" ||
        child.type === "ClassDeclaration"
      ) {
        return;
      }
      visit(child);
      next();
    },
  });
}

/** Assignments and updates that `node` makes to instance `$state` variables. */
function stateWrites(
  node: Node | undefined,
  isState: (node: Node, name: string) => boolean,
): (AssignmentExpression | UpdateExpression)[] {
  const writes: (AssignmentExpression | UpdateExpression)[] = [];
  eachEvaluated(node, (child) => {
    const names =
      child.type === "AssignmentExpression"
        ? patternNames(child.left)
        : child.type === "UpdateExpression"
          ? patternNames(child.argument)
          : [];
    if (
      (child.type === "AssignmentExpression" || child.type === "UpdateExpression") &&
      names.some((name) => isState(child, name))
    ) {
      writes.push(child);
    }
  });
  return writes;
}

/**
 * require-effect-cleanup. Listeners and intervals that an effect or onMount callback starts when it
 * returns no cleanup function. A listener with options may pass `once` or a `signal`, and one
 * on an object the callback creates goes away with that object, so neither is reported.
 */
function uncleanedRegistrations(callback: Node | undefined, scopes: Scopes): Registration[] {
  if (!isFunctionNode(callback)) return [];
  const local = scopes.of(callback.body);
  const registrations: Registration[] = [];
  let returnsValue = false;
  eachEvaluated(callback.body, (node) => {
    if (node.type === "ReturnStatement" && node.argument) returnsValue = true;
    if (node.type !== "CallExpression") return;
    const callee = withoutTypeScript(node.callee);
    if (isGlobalCall(callee, intervalFunctions, scopes)) {
      registrations.push({ node });
      return;
    }
    const options = node.arguments[2];
    if (
      callee.type !== "MemberExpression" ||
      propertyName(callee) !== "addEventListener" ||
      (options !== undefined && !(options.type === "Literal" && typeof options.value === "boolean"))
    ) {
      return;
    }
    const target = baseIdentifier(callee.object);
    const owner = target && scopes.of(target).owner(target.name);
    if (target === undefined || (owner !== undefined && isWithin(owner, local))) return;
    registrations.push({
      node,
      listener: { target, owner, fingerprint: fingerprint(node.arguments[1] ?? null) },
    });
  });
  if (callback.async) return registrations;
  if (callback.body.type !== "BlockStatement") {
    // An expression body is the return value; it is a cleanup unless it is the registration.
    const body = withoutTypeScript(callback.body);
    return registrations.filter(({ node }) => node === body);
  }
  return returnsValue ? [] : registrations;
}

const intervalFunctions: ReadonlySet<string> = new Set(["setInterval"]);

/** The identifier a member chain such as `a.b?.c` starts from. */
function baseIdentifier(node: Node): Identifier | undefined {
  let value = withoutTypeScript(node);
  while (value.type === "MemberExpression" || value.type === "ChainExpression") {
    value = withoutTypeScript(value.type === "MemberExpression" ? value.object : value.expression);
  }
  return value.type === "Identifier" ? value : undefined;
}

function isWithin(scope: Scope, ancestor: Scope): boolean {
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}

/**
 * prefer-derived. The state an effect only sets to a primitive value computed from component
 * values: `$effect(() => { doubled = count * 2; })`. A primitive cannot be deeply reactive, so
 * `$derived` behaves the same, except that it has the value from the first render on.
 */
function derivedByEffect(
  statement: Node,
  isState: (node: Node, name: string) => boolean,
  isDerivable: (value: Expression, state: string) => boolean,
): string | undefined {
  if (statement.type !== "ExpressionStatement") return undefined;
  const call = statement.expression;
  if (call.type !== "CallExpression") return undefined;
  const rune = runeName(call.callee);
  const [callback] = call.arguments;
  if (
    (rune !== "$effect" && rune !== "$effect.pre") ||
    !isFunctionNode(callback) ||
    callback.async ||
    callback.params.length > 0
  ) {
    return undefined;
  }
  const { body } = callback;
  const [only] = body.type === "BlockStatement" ? body.body : [];
  const assignment =
    body.type !== "BlockStatement"
      ? body
      : body.body.length === 1 && only?.type === "ExpressionStatement"
        ? only.expression
        : undefined;
  if (
    assignment?.type !== "AssignmentExpression" ||
    assignment.operator !== "=" ||
    assignment.left.type !== "Identifier"
  ) {
    return undefined;
  }
  const state = assignment.left.name;
  return isState(assignment, state) &&
    isPrimitive(assignment.right) &&
    isDerivable(assignment.right, state)
    ? state
    : undefined;
}

/** Whether an expression's value is a primitive whatever its operands are. */
function isPrimitive(node: Expression): boolean {
  const value = withoutTypeScript(node);
  switch (value.type) {
    case "Literal":
      return !("regex" in value);
    case "TemplateLiteral":
    case "BinaryExpression":
      return true;
    case "UnaryExpression":
      return value.operator !== "delete";
    case "LogicalExpression":
      return isPrimitive(value.left) && isPrimitive(value.right);
    case "ConditionalExpression":
      return isPrimitive(value.consequent) && isPrimitive(value.alternate);
    default:
      return false;
  }
}

/**
 * Whether `$derived(value)` can replace an effect that sets `state` to `value`: the value reads at
 * least one component value, and not the state itself, an element bound with `bind:this`, or the
 * environment. `$derived` runs during render, before elements exist, and on the server.
 */
function derivable(
  value: Expression,
  state: string,
  scopes: Scopes,
  instance: Scope,
  bound: ReadonlyMap<string, ReadonlySet<Scope | undefined>>,
): boolean {
  let readsComponent = false;
  let safe = true;
  walk<AST.SvelteNode, null>(value, null, {
    _(node, { next }) {
      if (!isTypeOnly(node)) next();
    },
    CallExpression(node, { next }) {
      const callee = withoutTypeScript(node.callee);
      // A function of the component's may read elements or the environment.
      if (callee.type === "Identifier" && !pureGlobals.has(callee.name)) safe = false;
      next();
    },
    Identifier(node, { path }) {
      if (!isReference(node, path.at(-1))) return;
      const owner = scopes.of(node).owner(node.name);
      if (owner === undefined) {
        if (!pureGlobals.has(node.name)) safe = false;
      } else if (owner === instance) {
        readsComponent = true;
        if (node.name === state || bound.get(node.name)?.has(owner)) safe = false;
      }
    },
  });
  return readsComponent && safe;
}

function checkElement(
  element: AST.ElementLike,
  scopes: Scopes,
  bound: Map<string, Set<Scope | undefined>>,
  report: Reporter,
): void {
  const directives = new Set<string>();
  for (const attribute of element.attributes) {
    if (
      attribute.type === "BindDirective" &&
      attribute.name === "this" &&
      (element.type === "RegularElement" || element.type === "SvelteElement")
    ) {
      const target = withoutTypeScript(attribute.expression);
      if (target.type === "Identifier") {
        const owners = bound.get(target.name) ?? new Set();
        owners.add(scopes.of(target).owner(target.name));
        bound.set(target.name, owners);
      }
    }

    if (
      attribute.type === "Attribute" &&
      eventTargets.has(element.type) &&
      attribute.name.startsWith("on")
    ) {
      const value =
        Array.isArray(attribute.value) && attribute.value.length === 1
          ? attribute.value[0]
          : attribute.value;
      if (value !== true && !Array.isArray(value) && value?.type === "ExpressionTag") {
        checkHandler(value.expression, scopes, report);
      }
    }
    if (attribute.type === "OnDirective" && attribute.expression) {
      checkHandler(attribute.expression, scopes, report);
    }

    if (attribute.type === "OnDirective" || attribute.type === "UseDirective") {
      const modifiers =
        attribute.type === "OnDirective" ? attribute.modifiers.toSorted().join(",") : "";
      const key = `${attribute.type}:${attribute.name}:${modifiers}:${fingerprint(attribute.expression)}`;
      if (directives.has(key)) {
        report(attribute, "no-dupe-directives", "Remove the duplicate event or action directive.");
      }
      directives.add(key);
    }
  }
}

/** Structural identity of an expression: positions and raw spellings ignored, BigInts by value. */
function fingerprint(node: Node | null): string {
  return JSON.stringify(node, (key, value: unknown) => {
    if (key === "start" || key === "end" || key === "loc" || key === "raw") return undefined;
    return typeof value === "bigint" ? { bigint: value.toString() } : value;
  });
}

/** Report a handler that is not a function, following a name through `const` initializers. */
function checkHandler(expression: Expression, scopes: Scopes, report: Reporter): void {
  let value = withoutTypeScript(expression);
  const seen = new Set<Expression>();
  while (value.type === "Identifier" && !seen.has(value)) {
    seen.add(value);
    const init = scopes.of(value).constInit(value.name);
    if (init === null) break;
    value = withoutTypeScript(init);
  }
  const notFunction =
    value.type === "ObjectExpression" ||
    value.type === "ArrayExpression" ||
    value.type === "ClassExpression" ||
    value.type === "TemplateLiteral" ||
    (value.type === "Literal" && ("regex" in value || "bigint" in value || value.value !== null));
  if (notFunction) {
    report(expression, "no-not-function-handler", "Pass a function as the event handler.");
  }
}

type TypeScriptValue = Extract<Expression, { type: `TS${string}` }>;

/** TypeScript's `as`, `satisfies`, `!`, and `<T>` wrappers, which Svelte strips from a value. */
function isTypeScriptValue(node: { readonly type: string }): node is TypeScriptValue {
  return (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSTypeAssertion"
  );
}

/** The value inside any TypeScript wrappers. */
function withoutTypeScript<Value extends Node>(node: Value): Value | Expression {
  let value: Value | Expression = node;
  while (isTypeScriptValue(value)) value = value.expression;
  return value;
}

/** The node that uses `node`'s value, and its child holding it, past `?.` and TypeScript wrappers. */
function userOf(
  node: AST.SvelteNode,
  path: readonly AST.SvelteNode[],
): { readonly use: AST.SvelteNode | undefined; readonly used: AST.SvelteNode } {
  let used = node;
  for (const parent of path.toReversed()) {
    if (parent.type !== "ChainExpression" && !isTypeScriptValue(parent)) {
      return { use: parent, used };
    }
    used = parent;
  }
  return { use: undefined, used };
}

/** Whether some reference in the key resolves to the each block's own item or index. */
function keyReferencesItem(key: Expression, scopes: Scopes): boolean {
  const each = scopes.of(key);
  let found = false;
  walk<AST.SvelteNode, null>(key, null, {
    _(node, { next }) {
      if (!isTypeOnly(node)) next();
    },
    Identifier(node, { path, stop }) {
      if (isReference(node, path.at(-1)) && scopes.of(node).owner(node.name) === each) {
        found = true;
        stop();
      }
    },
  });
  return found;
}

/** Text mustaches, and mustaches in an attribute value with more than one part. */
function isInterpolated(parent: AST.SvelteNode | undefined): boolean {
  if (parent?.type === "Fragment") return true;
  return (
    (parent?.type === "Attribute" || parent?.type === "StyleDirective") &&
    Array.isArray(parent.value) &&
    parent.value.length > 1
  );
}

/** The static name of `a.b`, `a["b"]`, or ``a[`b`]``; undefined for anything computed. */
function propertyName(node: MemberExpression): string | undefined {
  const property = withoutTypeScript(node.property);
  if (!node.computed) return property.type === "Identifier" ? property.name : undefined;
  if (property.type === "Literal" && typeof property.value === "string") return property.value;
  if (property.type === "TemplateLiteral" && property.expressions.length === 0) {
    return property.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

/** A call such as `setTimeout(...)` or `window.setTimeout(...)` on the global, not a shadowing binding. */
function isGlobalCall(
  callee: Expression | Super,
  functions: ReadonlySet<string>,
  scopes: Scopes,
): boolean {
  if (callee.type === "Identifier") {
    return functions.has(callee.name) && !scopes.of(callee).owner(callee.name);
  }
  if (callee.type !== "MemberExpression") return false;
  const object = withoutTypeScript(callee.object);
  const name = propertyName(callee);
  return (
    object.type === "Identifier" &&
    globalObjects.has(object.name) &&
    !scopes.of(object).owner(object.name) &&
    name !== undefined &&
    functions.has(name)
  );
}

function isCodeString(node: Node | undefined): boolean {
  const value = node && withoutTypeScript(node);
  return (
    value?.type === "TemplateLiteral" ||
    (value?.type === "Literal" && typeof value.value === "string")
  );
}
