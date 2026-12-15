# svelte-policy

## 0.1.1

### Patch Changes

- ef70dc6: Report unused `svelte-ignore` comments in components that set `customRenderer` in `<svelte:options>`.

## 0.1.0

### Minor Changes

- a14f371: First release: the `svelte-policy` CLI and `checkSvelte` API check Svelte components on the compiler's AST, and the `svelte-policy/oxlint` plugin applies the same selector rules to TypeScript. Both read `svelte-policy.json`.
