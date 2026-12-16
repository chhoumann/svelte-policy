---
"svelte-policy": minor
---

Add three rules for runes: `require-effect-cleanup` reports listeners and intervals that `$effect`, `$effect.pre`, or `onMount` starts without a cleanup function, `no-state-mutation-in-derived` reports state writes inside `$derived` that make Svelte throw `state_unsafe_mutation`, and `prefer-derived` warns about an effect that only sets state that `$derived` can compute. The first two are errors by default, so a project that breaks them fails the check until it fixes them or turns them off.
