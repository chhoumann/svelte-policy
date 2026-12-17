import esquery from "esquery";
import { parse, type AST } from "svelte/compiler";
import { walk } from "zimmerframe";
import { withoutTypeScript } from "./checks/ast";
import { cleanupChecks } from "./checks/cleanup";
import type { Context, Reporter, Visitor } from "./checks/context";
import { derivedChecks } from "./checks/derived";
import { ignoreChecks, isCompileError } from "./checks/ignores";
import { scriptChecks } from "./checks/script";
import { templateChecks } from "./checks/template";
import type { Policy } from "./config";
import { buildScopes, type Scope, type Scopes } from "./scope";
import type { Diagnostic } from "./types";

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

  if (root) checkTree(root, source, filename, policy, report);
  return found.sort((a, b) => a.offset - b.offset).map(({ diagnostic }) => diagnostic);
}

function checkTree(
  root: AST.Root,
  source: string,
  filename: string,
  policy: Policy,
  report: Reporter,
): void {
  const visitors = new Map<string, Visitor[]>();
  const finish: (() => void)[] = [];
  const bound = new Map<string, Set<Scope | undefined>>();
  let scopes: Scopes | undefined;
  const context: Context = {
    root,
    report,
    bound,
    scopes: {
      of(node) {
        return (scopes ??= buildScopes(root)).of(node);
      },
    },
    enabled: (rule) => policy.severity(rule) !== "off",
    on(type, visit) {
      const bucket = visitors.get(type) ?? [];
      // The walker dispatches each visitor only for its registered node type.
      bucket.push(visit as Visitor);
      visitors.set(type, bucket);
    },
    after(check) {
      finish.push(check);
    },
  };
  if (
    context.enabled("no-dom-manipulating") ||
    context.enabled("require-effect-cleanup") ||
    context.enabled("prefer-derived")
  ) {
    context.on("BindDirective", (attribute, path) => {
      const element = path.at(-1);
      if (
        attribute.name !== "this" ||
        (element?.type !== "RegularElement" && element?.type !== "SvelteElement")
      ) {
        return;
      }
      const target = withoutTypeScript(attribute.expression);
      if (target.type === "Identifier") {
        const owners = bound.get(target.name) ?? new Set();
        owners.add(context.scopes.of(target).owner(target.name));
        bound.set(target.name, owners);
      }
    });
  }
  const ignore = context.enabled("no-unused-svelte-ignore")
    ? ignoreChecks(context, source, filename)
    : undefined;
  templateChecks(context);
  scriptChecks(context, policy.consoleMessage);
  derivedChecks(context);
  if (context.enabled("require-effect-cleanup")) cleanupChecks(context);

  walk<AST.SvelteNode, null>(root, null, {
    StyleSheet() {},
    _(node, { path, next }) {
      ignore?.(node, path);
      if ("start" in node) {
        const queries = policy.queriesFor(node.type);
        if (queries.length) {
          const ancestry = path.toReversed();
          for (const { rule, message, query } of queries) {
            if (esquery.matches(node, query, ancestry)) report(node, rule, message);
          }
        }
      }
      for (const visit of visitors.get(node.type) ?? []) visit(node, path);
      next();
    },
  });
  for (const check of finish) check();
}
