<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-light.png">
  <img alt="svelte-policy: Svelte 5 lint rules that read the compiler's AST. The syntax tree of an each block shows a missing key, which require-each-key reports as: Give each block a stable key." src="docs/assets/hero-light.png" width="100%">
</picture>
</p>

svelte-policy checks Svelte 5 components with your project's own compiler, and its [oxlint](https://oxc.rs/docs/guide/usage/linter.html) plugin applies the same bans to your TypeScript.

```sh
pnpm add -D svelte-policy
pnpm exec svelte-policy
```

It checks every component under `./src`, or the paths you pass. No config file or ESLint needed.

## Why

Oxlint checks the `<script>` blocks of a `.svelte` file and skips the markup. svelte-policy reads the whole component:

- **Markup:** missing each keys, handlers that are not functions, stale `svelte-ignore` comments.
- **Effects:** listeners and intervals that `$effect` starts and never cleans up.
- **Your own bans:** one selector covers scripts, template expressions, and TypeScript.

## A catch and its fix

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/specimen-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/specimen-light.png">
  <img alt="svelte-policy reports two errors in Cart.svelte and exits 1: require-each-key at 5:1, and restricted-syntax at 6:20 with the message Use formatPrice(). The developer adds the key (item.id) and calls formatPrice. The next run reports 0 errors and exits 0." src="docs/assets/specimen-light.png" width="100%">
</picture>
</p>

svelte-policy reports problems and never edits your files, so the fix is yours. `require-each-key` is built in. The `toFixed` ban comes from the config below.

## How it works

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/architecture-light.png">
  <img alt="Svelte components go through svelte-policy, which runs 17 rules of its own plus 5 shared rules. TypeScript and JavaScript modules go through oxlint, which runs its own rules plus the same 5. The shared rules are your bans plus 4 built in, so Cart.svelte and receipt.ts report the same message. Any error from either tool fails CI with exit code 1." src="docs/assets/architecture-light.png" width="100%">
</picture>
</p>

Run `svelte-policy && oxlint` in CI. svelte-policy exits 0 when nothing is an error, 1 when something is, and 2 when a config or path is invalid.

## Configure

Add a `svelte-policy.json` to change severities or ban your own patterns with [esquery](https://github.com/estools/esquery) selectors:

```json
{
  "rules": {
    "no-svelte-store": "error",
    "prefer-derived": "off"
  },
  "restrictedSyntax": [
    {
      "selector": "CallExpression[callee.property.name=\"toFixed\"]",
      "message": "Use formatPrice()."
    }
  ]
}
```

The nearest `svelte-policy.json` at or above a component wins. Configs are not merged, and rules it does not name keep their defaults.

To apply the shared rules to modules, load the plugin in `.oxlintrc.json`:

```json
{
  "jsPlugins": ["svelte-policy/oxlint"],
  "overrides": [
    {
      "files": ["src/**/*.ts"],
      "rules": {
        "svelte-policy/restricted-syntax": "error",
        "svelte-policy/no-svelte-internal": "error"
      }
    }
  ]
}
```

## Rules

Every rule is an error by default unless marked _warn_ or _off_.

**Shared with oxlint**

- `restricted-syntax`: code that matches your selectors.
- `no-svelte-internal`: imports from `svelte/internal`.
- `no-svelte-store` _(off)_: imports from `svelte/store`.
- `runes-only` _(off)_: `$:` statements and `createEventDispatcher`.
- `no-inspect` _(warn)_: `$inspect(...)` calls.

**Markup**

- `require-each-key`: an each block with an item and no key.
- `valid-each-key`: a key that ignores the item and index.
- `no-not-function-handler`: an event handler that is not a function.
- `no-dupe-else-if-blocks`: a condition an earlier branch covers.
- `no-dupe-directives`: identical `on:` or `use:` directives.
- `no-object-in-text-mustaches`: an object or function used as text.
- `no-raw-special-elements`: `<window>` without `svelte:`, and similar.
- `no-at-html-tags`: `{@html ...}` tags.
- `no-at-debug-tags` _(warn)_: `{@debug ...}` tags.

**Effects and runes**

- `require-effect-cleanup`: a listener or interval left running.
- `no-state-mutation-in-derived`: a `$state` write inside `$derived`.
- `prefer-derived` _(warn)_: an effect that only computes a value.

**Script and comments**

- `no-console`: anything but `console.warn` and `console.error`.
- `no-new-func`: code built with `Function(...)`.
- `no-implied-eval`: a code string passed to a timer.
- `no-dom-manipulating`: direct DOM edits to a `bind:this` element.
- `no-unused-svelte-ignore`: a `svelte-ignore` that suppresses nothing.

## Reference

<details>
<summary><strong>Rule details</strong></summary>

- `no-svelte-store` and `runes-only` are off because stores and legacy components are still valid Svelte 5. Turn them on when every component uses runes.
- `no-svelte-internal` and `no-svelte-store` also report re-exports.
- `no-console` accepts `{ "severity": "error", "message": "Use the logger." }`, so its message can name your logger.
- `no-raw-special-elements` covers `<head>`, `<body>`, `<window>`, `<document>`, `<element>`, and `<options>`.
- `no-not-function-handler` reports a literal, object, array, or class, written inline or named through a `const`.
- `no-object-in-text-mustaches` also checks attribute values that contain text.
- A component that does not parse produces one error. Its rule is the compiler's error code, such as `block_unclosed`.

**`require-effect-cleanup`** checks `$effect`, `$effect.pre`, and `onMount`:

```svelte
<script>
  let width = $state(0);
  $effect(() => {
    window.addEventListener("resize", () => (width = window.innerWidth)); // reported
  });

  const measure = () => (width = window.innerWidth);
  $effect(() => {
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  });
</script>
```

A cleanup must remove the same listener from the same target for the same event and capture flag, or clear the interval by its handle. A new arrow function creates a different listener. For `onMount`, a matching `onDestroy` also counts. Effects can rerun before destruction, so each effect needs its own cleanup.

The rule skips listeners with options that may pass `once` or a `signal`, listeners on objects the callback creates, and listeners on elements bound with `bind:this`.

**`no-state-mutation-in-derived`** reports writes that make Svelte throw `state_unsafe_mutation`:

```svelte
<script>
  let count = $state(0);
  const next = $derived.by(() => {
    count += 1; // reported
    return count;
  });
</script>
```

**`prefer-derived`** reports an effect that only keeps one value in sync. `$derived` has the value from the first render on and is still writable:

```svelte
<script>
  let count = $state(0);
  let doubled = $state(0);
  // reported
  $effect(() => {
    doubled = count * 2;
  });

  let tripled = $derived(count * 3);
</script>
```

It reports only primitive values, such as arithmetic, comparisons, and template strings, because `$state` makes objects and arrays deeply reactive and `$derived` does not. It skips a value that reads the state itself, an element bound with `bind:this`, a browser global, or a potentially impure call such as `Math.random()`, since `$derived` runs during render and on the server.

</details>

<details>
<summary><strong>oxlint plugin</strong></summary>

`.oxlintrc.json` decides which plugin rules run, on which files, and at which severity. `svelte-policy.json` supplies only the `restrictedSyntax` selectors, read from the file nearest each linted file, so oxlint can run from any directory.

To report under your own prefix, such as `acme(restricted-syntax)`, give the plugin a name:

```json
{
  "jsPlugins": [{ "name": "acme", "specifier": "svelte-policy/oxlint" }]
}
```

Oxlint's JavaScript plugin API is in alpha. This package is tested against standalone oxlint 1.87.0 and the version bundled with Vite+.

</details>

<details>
<summary><strong>CLI output and exit codes</strong></summary>

Each diagnostic prints on one line as `path:line:column severity rule: message`, with an absolute path. A summary line follows.

- **0:** no diagnostic is an error. Warnings do not fail the run.
- **1:** at least one diagnostic is an error.
- **2:** a config file is invalid, a path does not exist, or an option was passed.

Directories are searched recursively and `node_modules` is skipped. The CLI has no options. To fail on a rule that warns, set it to `"error"`. An unknown key, unknown rule, invalid severity, or selector that does not parse is a config error that names the file.

</details>

<details>
<summary><strong>Programmatic API</strong></summary>

```ts
import { checkSvelte, type Config, type Diagnostic } from "svelte-policy";

const diagnostics: Diagnostic[] = checkSvelte(source, "/work/app/src/App.svelte");

const config: Config = { rules: { "runes-only": "error" } };
const strict = checkSvelte(source, "App.svelte", config);
```

`checkSvelte(source, filename?, config?)` returns diagnostics sorted by position. Without `config`, it reads the nearest `svelte-policy.json` at or above `filename`. With `config`, it validates that object the same way and reads no files. An invalid config throws an `Error`.

- `Diagnostic` has `filename`, `line` and `column` (both 1-based), `rule`, `message`, and `severity` (`"error"` or `"warning"`).
- `isRuleId(diagnostic.rule)` tells a policy rule from a compiler error code. `ruleIds` lists the policy rules.
- `clearConfigCache()` releases cached policies. Edited, new, and removed config files are already picked up on each call.
- `Config`, `RuleId`, `Severity`, and `Selector` are exported types.

</details>

<details>
<summary><strong>Known limitations</strong></summary>

- `no-unused-svelte-ignore` reads a comment's codes in the mode the compiler infers from the component, not from `compilerOptions.runes` in your Svelte config. A component that your config forces into runes mode but that uses no runes is read as a legacy component.
- `no-dom-manipulating` follows the name bound with `bind:this`, not aliases of it.
- A `let:` directive on a component also scopes children that fill a named slot, though Svelte gives those children only their own slot's names. `no-not-function-handler` can miss a handler there that names an outer `const`.
- `valid-each-key` checks that the key uses the item or index. It does not prove that keys are unique.
- `require-effect-cleanup` checks only calls the callback makes itself, not calls in functions it defines. It compares references by binding and static property path. It cannot verify a named cleanup returned by an external factory or prove cleanup on every control-flow path.
- `no-state-mutation-in-derived` and `prefer-derived` know only `$state` variables declared at the top of the instance script, and `no-state-mutation-in-derived` reports only writes to the variable itself, not to its properties.
- `no-dupe-else-if-blocks` and `no-dupe-directives` do not see through TypeScript, so they miss duplicates that differ only in a type annotation or assertion.

</details>

## Requirements

Node 20.19, or 22.12 and later. Svelte 5.57 or later, installed in your project. [MIT](LICENSE) licensed.
