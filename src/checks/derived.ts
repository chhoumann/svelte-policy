import type { AssignmentExpression, Expression, Node, UpdateExpression } from "estree";
import type { AST } from "svelte/compiler";
import { walk } from "zimmerframe";
import { isReference, isTypeOnly, patternNames, type Scope, type Scopes } from "../scope";
import { eachEvaluated, isFunctionNode, propertyName, runeName, withoutTypeScript } from "./ast";
import type { Context } from "./context";

export function derivedChecks({ enabled, root, scopes, bound, on, after, report }: Context): void {
  const mutation = enabled("no-state-mutation-in-derived");
  const prefer = enabled("prefer-derived");
  if (!root.instance || (!mutation && !prefer)) return;
  const states = stateNames(root);
  if (!states.size) return;
  const instance = scopes.of(root.instance.content);
  const isState = (node: Node, name: string) =>
    states.has(name) && scopes.of(node).owner(name) === instance;
  if (mutation)
    on("CallExpression", (node) => {
      const callee = withoutTypeScript(node.callee);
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
    });
  if (prefer)
    after(() => {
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
    });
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

/** The body of a function argument, which `$derived.by` runs. */
function functionBody(node: Node | undefined): Node | undefined {
  return isFunctionNode(node) ? node.body : undefined;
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

/** Global references permitted in a value. Calls need a separate purity check. */
const allowedGlobals: ReadonlySet<string> = new Set([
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

const conversions = new Set(["Number", "String", "Boolean"]);
const mathMethods = new Set([
  "abs",
  "acos",
  "acosh",
  "asin",
  "asinh",
  "atan",
  "atan2",
  "atanh",
  "cbrt",
  "ceil",
  "clz32",
  "cos",
  "cosh",
  "exp",
  "expm1",
  "floor",
  "fround",
  "hypot",
  "imul",
  "log",
  "log10",
  "log1p",
  "log2",
  "max",
  "min",
  "pow",
  "round",
  "sign",
  "sin",
  "sinh",
  "sqrt",
  "tan",
  "tanh",
  "trunc",
]);

function pureCall(callee: Node, scopes: Scopes): boolean {
  if (callee.type === "Identifier")
    return conversions.has(callee.name) && !scopes.of(callee).owner(callee.name);
  if (callee.type !== "MemberExpression") return false;
  const object = withoutTypeScript(callee.object);
  return (
    object.type === "Identifier" &&
    object.name === "Math" &&
    !scopes.of(object).owner("Math") &&
    mathMethods.has(propertyName(callee) ?? "")
  );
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
      if (isTypeOnly(node)) return;
      if (
        node.type === "TaggedTemplateExpression" ||
        node.type === "NewExpression" ||
        node.type === "AssignmentExpression" ||
        node.type === "UpdateExpression" ||
        (node.type === "CallExpression" && !pureCall(withoutTypeScript(node.callee), scopes))
      ) {
        safe = false;
        return;
      }
      next();
    },
    Identifier(node, { path }) {
      if (!isReference(node, path.at(-1))) return;
      const owner = scopes.of(node).owner(node.name);
      if (owner === undefined) {
        if (!allowedGlobals.has(node.name)) safe = false;
      } else if (owner === instance) {
        readsComponent = true;
        if (node.name === state || bound.get(node.name)?.has(owner)) safe = false;
      }
    },
  });
  return readsComponent && safe;
}
