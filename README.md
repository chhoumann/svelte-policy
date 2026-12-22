<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-light.png">
  <img alt="svelte-policy: Svelte 5 lint rules that read the compiler's AST. The syntax tree of an each block shows an empty key slot, reported by require-each-key." src="docs/assets/hero-light.png" width="100%">
</picture>
</p>

svelte-policy checks Svelte 5 components with your project's own compiler, and its [oxlint](https://oxc.rs/docs/guide/usage/linter.html) plugin applies the same syntax bans to your TypeScript.

```sh
pnpm add -D svelte-policy
pnpm exec svelte-policy
pnpm exec svelte-policy src/lib
```

With no paths, it checks every component under `./src`. It needs no config file and no ESLint.

## Why

Oxlint checks the `<script>` blocks of a `.svelte` file and skips the markup. Missing each keys, event handlers that are not functions, and stale `svelte-ignore` comments go unreported.

svelte-policy covers that gap:

- **The whole component.** Scripts, template expressions, and blocks are read from one syntax tree.
- **Effects that leak.** It reports listeners and intervals that `$effect` starts and never cleans up.
- **Your own bans.** Write a selector once in `svelte-policy.json`. It applies in components and in TypeScript.

## How it works

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/architecture-light.png">
  <img alt="Svelte components go through svelte-policy, which parses them with the project's Svelte compiler and runs 17 rules of its own. TypeScript and JavaScript modules go through oxlint, which loads svelte-policy as a JS plugin. Five selector rules run in both, so one restrictedSyntax entry reports the same message in CheckoutForm.svelte and checkout.ts. In CI, each command exits 1 when it finds an error." src="docs/assets/architecture-light.png" width="100%">
</picture>
</p>

## A catch and its fix

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/specimen-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/specimen-light.png">
  <img alt="svelte-policy reports two errors in Orders.svelte and exits 1: require-effect-cleanup at 5:5 for an interval that is never cleared, and require-each-key at 9:1. The fix returns a cleanup function and adds the key (order.id). The next run reports 0 errors and exits 0." src="docs/assets/specimen-light.png" width="100%">
</picture>
</p>

Each diagnostic is one line: `file:line:column severity rule: message`.

## Add it to CI

```json
{
  "scripts": {
    "lint": "svelte-policy && oxlint"
  }
}
```

| Exit code | Meaning                                                                                       |
| --------- | --------------------------------------------------------------------------------------------- |
| 0         | No diagnostic is an error. Warnings do not fail the run.                                      |
| 1         | At least one diagnostic is an error.                                                          |
| 2         | A config file is invalid, a path does not exist, or an option was passed. Nothing is checked. |

The CLI has no options. To fail on a rule that warns, set it to `"error"`.

## Configure

`svelte-policy.json` is optional. Without one, every rule runs at its default severity.

```json
{
  "rules": {
    "no-svelte-store": "error",
    "no-console": { "severity": "error", "message": "Use the logger instead of console methods." }
  },
  "restrictedSyntax": [
    {
      "selector": "CallExpression[callee.name=\"track\"]",
      "message": "Use the analytics helper."
    }
  ]
}
```

- `rules` sets a rule to `"off"`, `"warn"`, or `"error"`. `no-console` also accepts an object, so its message can name your logger.
- `restrictedSyntax` lists [esquery](https://github.com/estools/esquery) selectors, each with the message to report where it matches.

A component uses the nearest `svelte-policy.json` in its directory or above. Files further up are not read. An unknown key, unknown rule, invalid severity, or selector that does not parse is an error that names the file.

## Rules

### In components and in oxlint

| Rule                 | Default | Reports                                                    |
| -------------------- | ------- | ---------------------------------------------------------- |
| `restricted-syntax`  | error   | Code that matches a `restrictedSyntax` selector.           |
| `no-svelte-internal` | error   | Imports and re-exports from `svelte/internal`.             |
| `no-svelte-store`    | off     | Imports and re-exports from `svelte/store`.                |
| `runes-only`         | off     | `$:` statements and named `createEventDispatcher` imports. |
| `no-inspect`         | warn    | `$inspect(...)` calls.                                     |

`no-svelte-store` and `runes-only` are off because stores and legacy components are still valid Svelte 5. Turn them on when every component uses runes.

### Markup

| Rule                          | Default | Reports                                                           |
| ----------------------------- | ------- | ----------------------------------------------------------------- |
| `no-at-html-tags`             | error   | `{@html ...}` tags.                                               |
| `no-at-debug-tags`            | warn    | `{@debug ...}` tags.                                              |
| `require-each-key`            | error   | An each block with an item and no key.                            |
| `valid-each-key`              | error   | An each block key that does not use the block's item or index.    |
| `no-dupe-else-if-blocks`      | error   | An `{:else if}` condition that an earlier branch already covers.  |
| `no-object-in-text-mustaches` | error   | An object, array, function, or class literal mixed into text.     |
| `no-raw-special-elements`     | error   | Special elements such as `<window>` without the `svelte:` prefix. |
| `no-dupe-directives`          | error   | Two identical `on:` or `use:` directives on one element.          |
| `no-not-function-handler`     | error   | An event handler that is a literal, object, array, or class.      |

The special elements are `<head>`, `<body>`, `<window>`, `<document>`, `<element>`, and `<options>`. The handler rule also follows a name to its `const`.

### Script and comments

| Rule                      | Default | Reports                                                                  |
| ------------------------- | ------- | ------------------------------------------------------------------------ |
| `no-console`              | error   | Console methods other than `console.warn` and `console.error`.           |
| `no-new-func`             | error   | `Function(...)` and `new Function(...)`.                                 |
| `no-implied-eval`         | error   | A string of code passed to `setTimeout`, `setInterval`, or `execScript`. |
| `no-dom-manipulating`     | error   | Structural or text changes to an element bound with `bind:this`.         |
| `no-unused-svelte-ignore` | error   | A `svelte-ignore` that names no code or suppresses no warning.           |

### Effects and runes

| Rule                           | Default | Reports                                                             |
| ------------------------------ | ------- | ------------------------------------------------------------------- |
| `require-effect-cleanup`       | error   | A listener or interval that an effect or `onMount` never cleans up. |
| `no-state-mutation-in-derived` | error   | A write to a top-level `$state` variable inside `$derived`.         |
| `prefer-derived`               | warn    | An effect that only sets `$state` to a computed primitive value.    |

A component that does not parse produces one error. Its rule is the compiler's error code, such as `block_unclosed`.

<details>
<summary><strong>What the effect rules accept and skip</strong></summary>

#### `require-effect-cleanup`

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

The rule reads `$effect`, `$effect.pre`, and `onMount`. A cleanup must remove the same listener from the same target for the same event and capture flag, or clear the interval by its handle. A new arrow function creates a different listener. For `onMount`, a matching `onDestroy` also counts. Effects can rerun before destruction, so each effect needs its own cleanup.

The rule skips listeners with options that may pass `once` or a `signal`, listeners on objects the callback creates, and listeners on elements bound with `bind:this`.

#### `no-state-mutation-in-derived`

These writes make Svelte throw `state_unsafe_mutation`:

```svelte
<script>
  let count = $state(0);
  const next = $derived.by(() => {
    count += 1; // reported
    return count;
  });
</script>
```

#### `prefer-derived`

`$derived` has the value from the first render on and is still writable:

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

The rule reports only primitive values, such as arithmetic, comparisons, and template strings, because `$state` makes objects and arrays deeply reactive and `$derived` does not. It skips a value that reads the state itself, an element bound with `bind:this`, a browser global, or a potentially impure call such as `Math.random()` or `api.getWidth()`, since `$derived` runs during render and on the server.

</details>

## Use the oxlint plugin

Add the plugin to `.oxlintrc.json` and turn on the rules you want, for the files you want:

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
    },
    {
      "files": ["**/*.svelte.ts"],
      "rules": {
        "svelte-policy/runes-only": "error",
        "svelte-policy/no-inspect": "warn"
      }
    }
  ]
}
```

`.oxlintrc.json` decides which plugin rules run, on which files, and at which severity. `svelte-policy.json` supplies only the `restrictedSyntax` selectors, read from the file nearest each linted file, so oxlint can run from any directory.

To report under your own prefix, such as `acme(restricted-syntax)`, give the plugin a name:

```json
{
  "jsPlugins": [{ "name": "acme", "specifier": "svelte-policy/oxlint" }]
}
```

Oxlint's JavaScript plugin API is in alpha. This package is tested against standalone oxlint 1.87.0 and the version bundled with Vite+.

## Call it from code

```ts
import { checkSvelte, type Config, type Diagnostic } from "svelte-policy";

const diagnostics: Diagnostic[] = checkSvelte(source, "/work/app/src/App.svelte");

const config: Config = { rules: { "runes-only": "error" } };
const strict = checkSvelte(source, "App.svelte", config);
```

`checkSvelte(source, filename = "Component.svelte", config?)` returns diagnostics sorted by position. Without `config`, it reads the nearest `svelte-policy.json` above `filename`. With `config`, it validates that object the same way and reads no files. An invalid config throws an `Error`.

| Export                                     | Purpose                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `Diagnostic`                               | `filename`, `line` and `column` (both 1-based), `rule`, `message`, and `severity` (`"error"` or `"warning"`). |
| `ruleIds`, `isRuleId(id)`                  | The policy rules. A parse error carries a compiler code in `rule`, and `isRuleId` tells the two apart.        |
| `clearConfigCache()`                       | Releases cached policies. Edited, new, and removed config files are already picked up on each call.           |
| `Config`, `RuleId`, `Severity`, `Selector` | Types for `svelte-policy.json`.                                                                               |

## Known limitations

<details>
<summary>Cases the rules miss or read differently</summary>

- `no-unused-svelte-ignore` reads a comment's codes in the mode the compiler infers from the component, not from `compilerOptions.runes` in your Svelte config. A component that your config forces into runes mode but that uses no runes is read as a legacy component.
- `no-dom-manipulating` follows the name bound with `bind:this`, not aliases of it.
- A `let:` directive on a component also scopes children that fill a named slot, though Svelte gives those children only their own slot's names. `no-not-function-handler` can miss a handler there that names an outer `const`.
- `valid-each-key` checks that the key uses the item or index. It does not prove that keys are unique.
- `require-effect-cleanup` checks only calls the callback makes itself, not calls in functions it defines. It compares references by binding and static property path. It cannot verify a named cleanup returned by an external factory or prove cleanup on every control-flow path.
- `no-state-mutation-in-derived` and `prefer-derived` know only `$state` variables declared at the top of the instance script, and `no-state-mutation-in-derived` reports only writes to the variable itself, not to its properties.
- `no-dupe-else-if-blocks` and `no-dupe-directives` do not see through TypeScript, so they miss duplicates that differ only in a type annotation or assertion.

</details>

## Requirements

Node 20.19, or 22.12 and later. Svelte 5.57 or later, installed in your project.

## License

[MIT](LICENSE)
