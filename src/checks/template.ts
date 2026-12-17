import type { Expression, Node } from "estree";
import type { AST } from "svelte/compiler";
import { walk } from "zimmerframe";
import { coveredByEarlierBranch } from "../conditions";
import { isReference, isTypeOnly, type Scopes } from "../scope";
import { withoutTypeScript } from "./ast";
import type { Context, Reporter } from "./context";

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

export function templateChecks({ enabled, on, report, scopes }: Context): void {
  if (enabled("no-at-html-tags"))
    on("HtmlTag", (node) => {
      report(node, "no-at-html-tags", "Render text or a Svelte component instead of raw HTML.");
    });
  if (enabled("no-at-debug-tags"))
    on("DebugTag", (node) => {
      report(node, "no-at-debug-tags", "Remove debugging tags before shipping.");
    });
  if (enabled("require-each-key"))
    on("EachBlock", (node) => {
      if (!node.key && node.context)
        report(node, "require-each-key", "Give each block a stable key.");
    });
  if (enabled("valid-each-key"))
    on("EachBlock", (node) => {
      if (node.key && !keyReferencesItem(node.key, scopes)) {
        report(node.key, "valid-each-key", "The key must reference this block's item or index.");
      }
    });
  if (enabled("no-dupe-else-if-blocks"))
    on("IfBlock", (node, path) => {
      if (node.elseif && coveredByEarlierBranch(node, path)) {
        report(
          node.test,
          "no-dupe-else-if-blocks",
          "This condition is already covered by an earlier branch.",
        );
      }
    });
  if (enabled("no-object-in-text-mustaches"))
    on("ExpressionTag", (node, path) => {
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
    });
  if (enabled("no-raw-special-elements"))
    on("RegularElement", (node) => {
      if (specialElements.has(node.name)) {
        report(
          node,
          "no-raw-special-elements",
          `Use <svelte:${node.name}> for this special element.`,
        );
      }
    });
  if (enabled("no-not-function-handler")) {
    on("Attribute", (attribute, path) => {
      const element = path.at(-1);
      if (element && eventTargets.has(element.type) && attribute.name.startsWith("on")) {
        const value =
          Array.isArray(attribute.value) && attribute.value.length === 1
            ? attribute.value[0]
            : attribute.value;
        if (value !== true && !Array.isArray(value) && value?.type === "ExpressionTag") {
          checkHandler(value.expression, scopes, report);
        }
      }
    });
    on("OnDirective", (attribute) => {
      if (attribute.expression) checkHandler(attribute.expression, scopes, report);
    });
  }
  if (enabled("no-dupe-directives")) {
    const seen = new Map<AST.SvelteNode, Set<string>>();
    const check = (
      attribute: AST.OnDirective | AST.UseDirective,
      path: readonly AST.SvelteNode[],
    ) => {
      const parent = path.at(-1);
      if (!parent) return;
      const directives = seen.get(parent) ?? new Set<string>();
      seen.set(parent, directives);
      const modifiers =
        attribute.type === "OnDirective" ? attribute.modifiers.toSorted().join(",") : "";
      const key = `${attribute.type}:${attribute.name}:${modifiers}:${fingerprint(attribute.expression)}`;
      if (directives.has(key)) {
        report(attribute, "no-dupe-directives", "Remove the duplicate event or action directive.");
      }
      directives.add(key);
    };
    on("OnDirective", check);
    on("UseDirective", check);
  }
}

/** Structural identity of an expression: ignore literal spelling but retain raw tagged template text. */
function fingerprint(node: Node | null): string {
  return JSON.stringify(node, function (this: { type?: string }, key, value: unknown) {
    if (typeof value === "number" && !Number.isFinite(value)) return { number: String(value) };
    if (
      key === "start" ||
      key === "end" ||
      key === "loc" ||
      (key === "raw" && this.type === "Literal")
    ) {
      return undefined;
    }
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
