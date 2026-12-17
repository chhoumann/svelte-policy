import type { CallExpression, MemberExpression, NewExpression, Node } from "estree";
import type { Scope } from "../scope";
import { isGlobalCall, propertyName, userOf, withoutTypeScript } from "./ast";
import type { Context } from "./context";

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

interface DomUse {
  readonly node: MemberExpression;
  readonly name: string;
  readonly owner: Scope | undefined;
}

export function scriptChecks(
  { enabled, on, after, scopes, report, bound }: Context,
  consoleMessage: string,
): void {
  const consoleEnabled = enabled("no-console");
  const domEnabled = enabled("no-dom-manipulating");
  const domUses: DomUse[] = [];
  if (consoleEnabled || domEnabled) {
    on("MemberExpression", (node, path) => {
      const object = withoutTypeScript(node.object);
      if (object.type !== "Identifier") return;
      const name = propertyName(node);
      const owner = scopes.of(object).owner(object.name);
      if (
        consoleEnabled &&
        object.name === "console" &&
        owner === undefined &&
        name !== "warn" &&
        name !== "error"
      ) {
        report(node, "no-console", consoleMessage);
      }
      if (!domEnabled) return;
      const { use, used } = userOf(node, path);
      if (
        name !== undefined &&
        ((use?.type === "CallExpression" && use.callee === used && domMethods.has(name)) ||
          (use?.type === "AssignmentExpression" && use.left === used && domProperties.has(name)))
      ) {
        domUses.push({ node, name: object.name, owner });
      }
    });
  }
  if (domEnabled)
    after(() => {
      for (const use of domUses) {
        if (bound.get(use.name)?.has(use.owner)) {
          report(
            use.node,
            "no-dom-manipulating",
            "Let Svelte update bound elements instead of changing their DOM structure or text directly.",
          );
        }
      }
    });
  if (enabled("no-new-func")) {
    const check = (node: NewExpression | CallExpression) => {
      const callee = withoutTypeScript(node.callee);
      if (
        callee.type === "Identifier" &&
        callee.name === "Function" &&
        !scopes.of(callee).owner("Function")
      ) {
        report(node, "no-new-func", "Do not construct code from strings.");
      }
    };
    on("NewExpression", check);
    on("CallExpression", check);
  }
  if (enabled("no-implied-eval"))
    on("CallExpression", (node) => {
      const callee = withoutTypeScript(node.callee);
      if (isGlobalCall(callee, timerFunctions, scopes) && isCodeString(node.arguments[0])) {
        report(node, "no-implied-eval", "Pass a callback instead of a code string.");
      }
    });
}

function isCodeString(node: Node | undefined): boolean {
  const value = node && withoutTypeScript(node);
  return (
    value?.type === "TemplateLiteral" ||
    (value?.type === "Literal" && typeof value.value === "string")
  );
}
