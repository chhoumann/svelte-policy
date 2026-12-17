declare module "esquery" {
  export type Query =
    | { readonly type: "identifier"; readonly value: string }
    | { readonly type: "compound" | "matches"; readonly selectors: readonly Query[] }
    | { readonly type: "child" | "descendant"; readonly right: Query }
    | {
        readonly type:
          | "wildcard"
          | "attribute"
          | "class"
          | "field"
          | "not"
          | "has"
          | "nth-child"
          | "nth-last-child"
          | "sibling"
          | "adjacent";
      };

  /** esquery reads any object with a string `type`, Svelte's template nodes included. */
  interface Node {
    readonly type: string;
  }

  const esquery: {
    parse(selector: string): Query;
    matches(node: Node, query: Query, ancestry?: readonly Node[]): boolean;
  };
  export default esquery;
}
