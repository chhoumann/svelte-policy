import { compile, type AST, type CompileError } from "svelte/compiler";
import { replacements, runtimeWarnings } from "../svelte-codes";
import type { Context, Visitor } from "./context";

interface Range {
  readonly start: number;
  readonly end: number;
}

export function isCompileError(error: unknown): error is CompileError {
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
  readonly siblings?: readonly AST.TemplateNode[];
  /** The next non-text node or the statement carrying the comment. */
  readonly target: Range | undefined;
}

export function ignoreChecks(
  { root, after, report }: Context,
  source: string,
  filename: string,
): Visitor {
  const suppressions: Suppression[] = [];
  const commented = new Map<number, Range>();

  after(checkIgnores);
  return (node, path) => {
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
      suppressions.push({ comment: node, text: node.data, target, siblings });
    }
  };

  /**
   * no-unused-svelte-ignore. Blank every svelte-ignore comment, compile, and report each code with
   * no matching warning inside the comment's target. A runtime-only code counts as used wherever
   * the comment has a target. The compile leaves `runes` unset, so the compiler infers the mode and
   * legacy components are checked too.
   */
  function checkIgnores(): void {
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
    for (const { comment, text, target, siblings } of suppressions) {
      for (const code of suppressedCodes(text, runes)) {
        const suppressed = suppressedWarnings(code, runes);

        const used =
          (target !== undefined && suppressed.some((warning) => runtimeWarnings.has(warning))) ||
          result.warnings.some((warning) => {
            if (!suppressed.includes(warning.code) || !warning.start) return false;
            const offset = warning.start.character;
            const contains = (node: Range) => node.start <= offset && offset < node.end;
            // Svelte attaches the style comment separately and checks all earlier
            // sibling comments for bidirectional controls in text.
            if (warning.code === "css_unused_selector") {
              return root.css?.content.comment?.start === comment.start;
            }
            return (
              (target && contains(target)) ||
              (warning.code === "bidirectional_control_characters" &&
                siblings?.some((node) => node.type === "Text" && contains(node)))
            );
          });
        if (!used) {
          report(
            comment,
            "no-unused-svelte-ignore",
            `Remove the unused svelte-ignore for ${code}.`,
          );
        }
      }
    }
  }
}
