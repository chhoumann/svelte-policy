import type {
  ArrowFunctionExpression,
  CallExpression,
  Expression,
  FunctionExpression,
  FunctionDeclaration,
  Identifier,
  Node,
} from "estree";
import type { AST } from "svelte/compiler";
import type { Scope, Scopes } from "../scope";
import {
  eachEvaluated,
  isFunctionNode,
  isGlobalCall,
  propertyName,
  runeName,
  withoutTypeScript,
} from "./ast";
import type { Context } from "./context";

const intervalFunctions = new Set(["setInterval"]);
const clearFunctions = new Set(["clearInterval"]);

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

/** The local names of a lifecycle hook imported from "svelte", with the scope that declares each. */
function lifecycleImports(root: AST.Root, scopes: Scopes, hook: string): Map<string, Scope> {
  const names = new Map<string, Scope>();
  for (const script of [root.module, root.instance]) {
    for (const statement of script?.content.body ?? []) {
      if (statement.type !== "ImportDeclaration" || statement.source.value !== "svelte") continue;
      for (const specifier of statement.specifiers) {
        if (
          specifier.type === "ImportSpecifier" &&
          (specifier.imported.type === "Identifier"
            ? specifier.imported.name
            : specifier.imported.value) === hook
        ) {
          names.set(specifier.local.name, scopes.of(statement));
        }
      }
    }
  }
  return names;
}

/** Compare references by binding and static member path. Two function literals
 * always create distinct listeners, even when their bodies are identical. */
function sameReference(left: Node | undefined, right: Node | undefined, scopes: Scopes): boolean {
  if (!left || !right) return false;
  const a = withoutTypeScript(left);
  const b = withoutTypeScript(right);
  if (a.type === "Identifier" && b.type === "Identifier") {
    return a.name === b.name && scopes.of(a).owner(a.name) === scopes.of(b).owner(b.name);
  }
  if (a.type === "MemberExpression" && b.type === "MemberExpression") {
    const name = propertyName(a);
    return (
      name !== undefined && name === propertyName(b) && sameReference(a.object, b.object, scopes)
    );
  }
  return false;
}

function removesListener(add: CallExpression, remove: CallExpression, scopes: Scopes): boolean {
  const target = withoutTypeScript(add.callee);
  const callee = withoutTypeScript(remove.callee);
  if (
    target.type !== "MemberExpression" ||
    callee.type !== "MemberExpression" ||
    propertyName(callee) !== "removeEventListener" ||
    !sameReference(target.object, callee.object, scopes)
  ) {
    return false;
  }
  const [event, listener, capture] = add.arguments;
  const [other, handler, flag] = remove.arguments;
  const sameEvent =
    event?.type === "Literal" && other?.type === "Literal"
      ? event.value === other.value
      : sameReference(event, other, scopes);
  return (
    sameEvent &&
    sameReference(listener, handler, scopes) &&
    (capture?.type === "Literal" && capture.value === true) ===
      (flag?.type === "Literal" && flag.value === true)
  );
}

function collectCalls(body: Node, calls: CallExpression[]): void {
  eachEvaluated(body, (node) => {
    if (node.type === "CallExpression") calls.push(node);
  });
}

export function cleanupChecks({ root, scopes, on, after, bound, report }: Context): void {
  const mounts = lifecycleImports(root, scopes, "onMount");
  const destroys = lifecycleImports(root, scopes, "onDestroy");
  const destroyCalls: CallExpression[] = [];
  const declarations: FunctionDeclaration[] = [];
  on("FunctionDeclaration", (node) => {
    declarations.push(node);
  });

  on("CallExpression", (node) => {
    const callee = withoutTypeScript(node.callee);
    const rune = runeName(callee);
    const [callback] = node.arguments;
    if (!isFunctionNode(callback)) return;
    const imported = (hooks: Map<string, Scope>) =>
      callee.type === "Identifier" &&
      hooks.has(callee.name) &&
      hooks.get(callee.name) === scopes.of(callee).owner(callee.name);
    if (imported(destroys)) {
      collectCalls(callback.body, destroyCalls);
    } else if (rune === "$effect" || rune === "$effect.pre" || imported(mounts)) {
      // Only onMount runs once. An effect must clean up before its next run.
      after(() => checkSetup(callback, rune ? [] : destroyCalls));
    }
  });

  function checkSetup(
    callback: ArrowFunctionExpression | FunctionExpression,
    extra: CallExpression[],
  ): void {
    const local = scopes.of(callback.body);
    const cleanups = [...extra];
    const intervals: { call: CallExpression; handle: Node | undefined }[] = [];
    const listeners: CallExpression[] = [];
    let returnsFactoryResult = false;
    function returned(expression: Expression) {
      if (callback.async) return;
      let value = withoutTypeScript(expression);
      if (value.type === "Identifier" && value.name !== "undefined") {
        const name = value;
        const declaration = declarations.find((fn) => fn.id && sameReference(name, fn.id, scopes));
        if (declaration) {
          collectCalls(declaration.body, cleanups);
          return;
        }
        const init = scopes.of(name).constInit(name.name);
        if (!init) return;
        value = withoutTypeScript(init);
        // A factory such as listen() may supply a disposer we cannot inspect.
        if (value.type === "CallExpression") {
          const callee = withoutTypeScript(value.callee);
          if (
            !isGlobalCall(callee, intervalFunctions, scopes) &&
            !(callee.type === "MemberExpression" && propertyName(callee) === "addEventListener")
          ) {
            returnsFactoryResult = true;
          }
        }
      }
      if (isFunctionNode(value)) collectCalls(value.body, cleanups);
    }
    if (callback.body.type !== "BlockStatement") returned(callback.body);
    eachEvaluated(callback.body, (node, parent) => {
      if (node.type === "ReturnStatement" && node.argument) returned(node.argument);
      if (node.type !== "CallExpression") return;
      const callee = withoutTypeScript(node.callee);
      if (isGlobalCall(callee, intervalFunctions, scopes)) {
        const handle =
          parent?.type === "VariableDeclarator"
            ? parent.id
            : parent?.type === "AssignmentExpression"
              ? parent.left
              : undefined;
        intervals.push({ call: node, handle });
        return;
      }
      if (callee.type !== "MemberExpression" || propertyName(callee) !== "addEventListener") return;
      const options = node.arguments[2];
      if (options && !(options.type === "Literal" && typeof options.value === "boolean")) return;
      const target = baseIdentifier(callee.object);
      if (!target) return;
      const owner = scopes.of(target).owner(target.name);
      if ((owner && isWithin(owner, local)) || bound.get(target.name)?.has(owner)) return;
      listeners.push(node);
    });
    if (returnsFactoryResult) return;
    for (const { call, handle } of intervals) {
      if (
        !cleanups.some(
          (cleanup) =>
            isGlobalCall(withoutTypeScript(cleanup.callee), clearFunctions, scopes) &&
            sameReference(handle, cleanup.arguments[0], scopes),
        )
      ) {
        report(
          call,
          "require-effect-cleanup",
          "Return a cleanup function that clears this interval.",
        );
      }
    }
    for (const listener of listeners) {
      if (!cleanups.some((cleanup) => removesListener(listener, cleanup, scopes))) {
        report(
          listener,
          "require-effect-cleanup",
          "Return a cleanup function that removes this listener.",
        );
      }
    }
  }
}
