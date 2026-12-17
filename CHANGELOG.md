# svelte-policy

## 0.2.1

### Patch Changes

- befdbbf: Refresh file policies after edits, match listeners and intervals to the cleanup returned by each effect, and skip unsafe `$derived` suggestions. Recognize valid style and text suppressions. Export rule IDs, policy types, and `clearConfigCache()` for integrations.

## 0.2.0

### Minor Changes

- c8132ed: Add three rules for runes: `require-effect-cleanup` reports listeners and intervals that `$effect`, `$effect.pre`, or `onMount` starts without a cleanup function, `no-state-mutation-in-derived` reports state writes inside `$derived` that make Svelte throw `state_unsafe_mutation`, and `prefer-derived` warns about an effect that only sets state that `$derived` can compute. The first two are errors by default, so a project that breaks them fails the check until it fixes them or turns them off.

## 0.1.1

### Patch Changes

- ef70dc6: Report unused `svelte-ignore` comments in components that set `customRenderer` in `<svelte:options>`.

## 0.1.0

### Minor Changes

- a14f371: First release: the `svelte-policy` CLI and `checkSvelte` API check Svelte components on the compiler's AST, and the `svelte-policy/oxlint` plugin applies the same selector rules to TypeScript. Both read `svelte-policy.json`.
