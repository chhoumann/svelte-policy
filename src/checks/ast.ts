import type {
  ArrowFunctionExpression,
  Expression,
  FunctionExpression,
  MemberExpression,
  Node,
  Super,
} from "estree";
import type { AST } from "svelte/compiler";
import { walk } from "zimmerframe";
import type { Scopes } from "../scope";

const globalObjects: ReadonlySet<string> = new Set(["window", "globalThis", "self", "global"]);

/** A rune's name, such as `$effect` or `$derived.by`. Svelte reserves `$` names, so none is shadowed. */
export function runeName(callee: Expression | Super): string | undefined {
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

type FunctionNode = FunctionExpression | ArrowFunctionExpression;

export function isFunctionNode(node: Node | undefined): node is FunctionNode {
  return node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression";
}

/** Calls `visit` on each node that runs when `node` is evaluated, skipping functions and classes. */
export function eachEvaluated(
  node: Node | undefined,
  visit: (node: AST.SvelteNode, parent: AST.SvelteNode | undefined) => void,
): void {
  if (node === undefined) return;
  walk<AST.SvelteNode, null>(node as AST.SvelteNode, null, {
    _(child, { path, next }) {
      if (
        child.type === "ArrowFunctionExpression" ||
        child.type === "FunctionExpression" ||
        child.type === "FunctionDeclaration" ||
        child.type === "ClassExpression" ||
        child.type === "ClassDeclaration"
      ) {
        return;
      }
      visit(child, path.at(-1));
      next();
    },
  });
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
export function withoutTypeScript<Value extends Node>(node: Value): Value | Expression {
  let value: Value | Expression = node;
  while (isTypeScriptValue(value)) value = value.expression;
  return value;
}

/** The node that uses `node`'s value, and its child holding it, past `?.` and TypeScript wrappers. */
export function userOf(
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

/** The static name of `a.b`, `a["b"]`, or ``a[`b`]``; undefined for anything computed. */
export function propertyName(node: MemberExpression): string | undefined {
  const property = withoutTypeScript(node.property);
  if (!node.computed) return property.type === "Identifier" ? property.name : undefined;
  if (property.type === "Literal" && typeof property.value === "string") return property.value;
  if (property.type === "TemplateLiteral" && property.expressions.length === 0) {
    return property.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

/** A call such as `setTimeout(...)` or `window.setTimeout(...)` on the global, not a shadowing binding. */
export function isGlobalCall(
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
