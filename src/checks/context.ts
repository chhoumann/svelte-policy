import type { AST } from "svelte/compiler";
import type { RuleId } from "../rules";
import type { Scope, Scopes } from "../scope";

export type Reporter = (node: { readonly start: number }, rule: RuleId, message: string) => void;

export type Visitor<Node = AST.SvelteNode> = (node: Node, path: readonly AST.SvelteNode[]) => void;

export interface Context {
  readonly root: AST.Root;
  readonly scopes: Scopes;
  readonly bound: ReadonlyMap<string, ReadonlySet<Scope | undefined>>;
  readonly report: Reporter;
  readonly enabled: (rule: RuleId) => boolean;
  readonly on: <Type extends AST.SvelteNode["type"]>(
    type: Type,
    visit: Visitor<Extract<AST.SvelteNode, { type: Type }>>,
  ) => void;
  readonly after: (check: () => void) => void;
}
