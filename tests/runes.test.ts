import { describe, expect, it } from "vite-plus/test";
import { checkSvelte } from "../src/index";

const check = (source: string) =>
  checkSvelte(source, "Component.svelte", {}).map(({ line, column, rule, message }) => ({
    line,
    column,
    rule,
    message,
  }));
const rulesOf = (source: string) => check(source).map(({ rule }) => rule);
const script = (code: string, markup = "") => `<script>${code}</script>${markup}`;

describe("require-effect-cleanup", () => {
  it.each([
    [
      "an interval cleared by a different effect",
      "$effect(() => { setInterval(tick, 10); }); $effect(() => () => clearInterval(other));",
    ],
    [
      "a listener removed in an unrelated function",
      "$effect(() => { window.addEventListener('a', f); }); function stop(){window.removeEventListener('a', f)}",
    ],
    [
      "a listener removed only on destroy",
      "import {onDestroy} from 'svelte'; $effect(() => { window.addEventListener('a', f); }); onDestroy(() => window.removeEventListener('a', f));",
    ],
    [
      "a returned cleanup removing a fresh arrow",
      "$effect(() => { window.addEventListener('a', () => {}); return () => window.removeEventListener('a', () => {}); });",
    ],
    [
      "a returned cleanup removing a fresh function",
      "$effect(() => { window.addEventListener('a', function() {}); return () => window.removeEventListener('a', function() {}); });",
    ],
    [
      "a cleanup for another target",
      "$effect(() => { window.addEventListener('a', f); return () => document.removeEventListener('a', f); });",
    ],
    [
      "a cleanup for another event",
      "$effect(() => { window.addEventListener('a', f); return () => window.removeEventListener('b', f); });",
    ],
    [
      "a cleanup for another capture flag",
      "$effect(() => { window.addEventListener('a', f, true); return () => window.removeEventListener('a', f); });",
    ],
    [
      "a cleanup shadowing the handler",
      "$effect(() => { window.addEventListener('a', f); return () => { const f = other; window.removeEventListener('a', f); }; });",
    ],
    [
      "a cleanup clearing a different interval",
      "$effect(() => { const id = setInterval(tick, 10); return () => clearInterval(other); });",
    ],
    ["a return of undefined", "$effect(() => { setInterval(tick, 10); return undefined; });"],
    [
      "a bare return next to an unrelated clear",
      "$effect(() => { setInterval(tick, 10); return; }); clearInterval(other);",
    ],
    [
      "an interval handle returned as cleanup",
      "$effect(() => { const id = setInterval(tick, 10); return id; });",
    ],
    [
      "a named cleanup that removes another listener",
      "$effect(() => { window.addEventListener('a', f); function stop(){window.removeEventListener('a', g)} return stop; });",
    ],
    [
      "a named arrow cleanup that clears the wrong handle",
      "$effect(() => { const id = setInterval(tick, 10); const stop = () => clearInterval(other); return stop; });",
    ],
    ["a window listener in $effect", "$effect(() => { window.addEventListener('resize', f); });"],
    [
      "a capture listener in $effect.pre",
      "$effect.pre(() => { document.addEventListener('keydown', f, true); });",
    ],
    [
      "a listener on a prop",
      "let { target } = $props(); $effect(() => { target.addEventListener('scroll', f); });",
    ],
    [
      "a listener after an early return",
      "$effect(() => { if (!on) return; window.addEventListener('resize', f); });",
    ],
    [
      "a listener that is the expression body",
      "$effect(() => window.addEventListener('resize', f));",
    ],
    [
      "a listener in onMount",
      "import { onMount } from 'svelte'; onMount(() => { document.body.addEventListener('click', () => {}); });",
    ],
    [
      "a listener in an async onMount, which cannot return a cleanup",
      "import { onMount } from 'svelte'; onMount(async () => { await ready; window.addEventListener('resize', f); return () => {}; });",
    ],
    [
      "an interval in a renamed onMount",
      "import { onMount as mounted } from 'svelte'; mounted(() => { const id = setInterval(tick, 1000); });",
    ],
    ["an interval on window", "$effect(() => { window.setInterval(tick, 1000); });"],
    [
      "a listener that a removal elsewhere does not match",
      "$effect(() => { window.addEventListener('resize', () => {}); }); function stop() { window.removeEventListener('resize', f); }",
    ],
  ])("reports %s", (_name, code) => {
    expect(rulesOf(script(code))).toEqual(["require-effect-cleanup"]);
  });

  it.each([
    [
      "a named cleanup clearing its own interval",
      "$effect(() => { const id = setInterval(tick, 10); function stop(){clearInterval(id)} return stop; });",
    ],
    [
      "a returned cleanup",
      "$effect(() => { window.addEventListener('resize', f); return () => window.removeEventListener('resize', f); });",
    ],
    [
      "an interval with a returned cleanup",
      "$effect(() => { const id = setInterval(tick, 1000); return () => clearInterval(id); });",
    ],
    [
      "an expression body that returns a cleanup",
      "import { on } from 'svelte/events'; $effect(() => on(window, 'resize', f));",
    ],
    [
      "an abort signal",
      "$effect(() => { const controller = new AbortController(); window.addEventListener('resize', f, { signal: controller.signal }); });",
    ],
    ["a once listener", "$effect(() => { window.addEventListener('load', f, { once: true }); });"],
    [
      "a listener on an object the callback creates",
      "let src = $state(''); $effect(() => { const image = new Image(); image.addEventListener('load', f); image.src = src; });",
    ],
    [
      "a removal in onDestroy",
      "import { onMount, onDestroy } from 'svelte'; onMount(() => { window.addEventListener('resize', f); }); onDestroy(() => window.removeEventListener('resize', f));",
    ],
    [
      "an interval cleared in onDestroy",
      "import { onMount, onDestroy } from 'svelte'; let id; onMount(() => { id = setInterval(tick, 1000); }); onDestroy(() => clearInterval(id));",
    ],
    [
      "a listener a nested function registers later",
      "$effect(() => { requestAnimationFrame(() => window.addEventListener('resize', f)); });",
    ],
    [
      "a cleanup the effect returns by name",
      "import { listen } from './events'; $effect(() => { const stop = listen(); window.addEventListener('resize', f); return stop; });",
    ],
    ["a timeout", "$effect(() => { setTimeout(f, 100); });"],
    ["a shadowed setInterval", "function setInterval(f) {} $effect(() => { setInterval(f); });"],
    [
      "an onMount that is not Svelte's",
      "import { onMount } from './lifecycle'; onMount(() => { window.addEventListener('resize', f); });",
    ],
    [
      "an onMount that is not imported",
      "onMount(() => { window.addEventListener('resize', f); });",
    ],
    ["a listener outside an effect", "function start() { window.addEventListener('resize', f); }"],
  ])("accepts %s", (_name, code) => {
    expect(rulesOf(script(code))).toEqual([]);
  });

  it("accepts a listener on an element bound with bind:this", () => {
    expect(
      rulesOf(
        script(
          "let el = $state(); $effect(() => { el?.addEventListener('scroll', f); });",
          "<div bind:this={el}></div>",
        ),
      ),
    ).toEqual([]);
  });

  it("reports at the registering call with the rule's message", () => {
    expect(
      check(
        "<script>\n$effect(() => {\n  window.addEventListener('resize', f);\n  setInterval(f, 10);\n});\n</script>",
      ),
    ).toEqual([
      {
        line: 3,
        column: 3,
        rule: "require-effect-cleanup",
        message: "Return a cleanup function that removes this listener.",
      },
      {
        line: 4,
        column: 3,
        rule: "require-effect-cleanup",
        message: "Return a cleanup function that clears this interval.",
      },
    ]);
  });
});

describe("no-state-mutation-in-derived", () => {
  it.each([
    ["an update in $derived", "let n = $state(0); const d = $derived(n++);"],
    ["a compound assignment in $derived", "let n = $state(0); const d = $derived((n += 1));"],
    [
      "an assignment in $derived.by",
      "let n = $state(0); const d = $derived.by(() => { n = 1; return 2; });",
    ],
    [
      "a destructuring assignment",
      "let a = $state(0); let b = $state(1); const d = $derived.by(() => { [a, b] = [b, a]; return a; });",
    ],
    ["raw state", "let n = $state.raw(0); const d = $derived.by(() => { n++; return n; });"],
    [
      "an assignment inside a nested block",
      "let n = $state(0); const d = $derived.by(() => { if (n > 1) { n = 0; } return n; });",
    ],
  ])("reports %s", (_name, code) => {
    expect(rulesOf(script(code))).toEqual(["no-state-mutation-in-derived"]);
  });

  it.each([
    [
      "a local variable",
      "let n = $state(0); const d = $derived.by(() => { let total = 0; total += n; return total; });",
    ],
    [
      "a local that shadows state",
      "let n = $state(0); const d = $derived.by(() => { let n = 1; n++; return n; });",
    ],
    ["a variable that is not state", "let plain = 0; const d = $derived(plain++);"],
    [
      "a function that a derived returns",
      "let n = $state(0); const increment = $derived(() => n++);",
    ],
    [
      "a write in a nested function",
      "let n = $state(0); const d = $derived.by(() => { const reset = () => (n = 0); return reset; });",
    ],
    [
      "a write in an event handler",
      "let n = $state(0); const d = $derived(n * 2); function click() { n++; }",
    ],
  ])("accepts %s", (_name, code) => {
    expect(rulesOf(script(code))).toEqual([]);
  });

  it("reports at the write with the rule's message", () => {
    expect(
      check(
        "<script>\nlet n = $state(0);\nconst d = $derived.by(() => {\n  n = 1;\n  return n;\n});\n</script>",
      ),
    ).toEqual([
      {
        line: 4,
        column: 3,
        rule: "no-state-mutation-in-derived",
        message: "Svelte throws when state is updated inside $derived.",
      },
    ]);
  });
});

describe("prefer-derived", () => {
  it.each([
    [
      "arithmetic",
      "let n = $state(0); let doubled = $state(0); $effect(() => { doubled = n * 2; });",
    ],
    [
      "a template literal from props",
      "let { first, last } = $props(); let name = $state(''); $effect.pre(() => { name = `${first} ${last}`; });",
    ],
    [
      "a comparison",
      "let items = $state([]); let empty = $state(true); $effect(() => { empty = items.length === 0; });",
    ],
    [
      "an expression body",
      "let hidden = $state(false); let visible = $state(true); $effect(() => (visible = !hidden));",
    ],
    [
      "a conditional of primitives",
      "let { ok } = $props(); let status = $state(''); $effect(() => { status = ok ? 'ready' : 'waiting'; });",
    ],
    [
      "raw state and a pure global",
      "let n = $state(0); let rounded = $state.raw(0); $effect(() => { rounded = Math.round(n) + 0; });",
    ],
  ])("reports %s", (_name, code) => {
    expect(rulesOf(script(code))).toEqual(["prefer-derived"]);
  });

  it.each([
    [
      "a random number",
      "let n = $state(0), y = $state(0); $effect(() => { y = n * Math.random(); });",
    ],
    [
      "a method on a prop",
      "let {api} = $props(); let y = $state(0); $effect(() => { y = api.getWidth() + 1; });",
    ],
    [
      "a shadowed Math",
      "let {Math, n} = $props(); let y = $state(0); $effect(() => { y = Math.round(n) + 1; });",
    ],
    [
      "a shadowed conversion",
      "let {Number, n} = $props(); let y = $state(0); $effect(() => { y = Number(n) + 1; });",
    ],
    ["a mounted flag", "let mounted = $state(false); $effect(() => { mounted = true; });"],
    [
      "a value that reads the state itself",
      "let n = $state(0); let total = $state(0); $effect(() => { total = total + n; });",
    ],
    [
      "an object value, which $state makes deeply reactive",
      "let items = $state([]); let done = $state([]); $effect(() => { done = items.filter((item) => item.done); });",
    ],
    [
      "a copied value",
      "let { value } = $props(); let draft = $state(''); $effect(() => { draft = value; });",
    ],
    [
      "a read of the environment",
      "let n = $state(0); let wide = $state(false); $effect(() => { wide = window.innerWidth > n; });",
    ],
    [
      "a call to a component function",
      "let n = $state(0); let size = $state(0); function measure() { return n; } $effect(() => { size = measure() * 2; });",
    ],
    [
      "several statements",
      "let n = $state(0); let a = $state(0); let b = $state(0); $effect(() => { a = n * 2; b = n * 3; });",
    ],
    [
      "a conditional assignment",
      "let { failed } = $props(); let open = $state(false); $effect(() => { if (failed) open = false; });",
    ],
    [
      "a compound assignment",
      "let n = $state(0); let total = $state(0); $effect(() => { total += n * 1; });",
    ],
    [
      "a variable that is not state",
      "let n = $state(0); let plain = 0; $effect(() => { plain = n * 2; });",
    ],
    [
      "an effect inside a function",
      "let n = $state(0); let doubled = $state(0); function start() { $effect(() => { doubled = n * 2; }); }",
    ],
  ])("accepts %s", (_name, code) => {
    expect(rulesOf(script(code))).toEqual([]);
  });

  it("accepts a read of an element bound with bind:this", () => {
    expect(
      rulesOf(
        script(
          "let el = $state(); let width = $state(0); $effect(() => { width = el.offsetWidth * 1; });",
          "<div bind:this={el}></div>",
        ),
      ),
    ).toEqual([]);
  });

  it("reports at the effect and names the state, as a warning", () => {
    expect(
      checkSvelte(
        "<script>\nlet n = $state(0);\nlet doubled = $state(0);\n$effect(() => {\n  doubled = n * 2;\n});\n</script>",
        "Component.svelte",
        {},
      ),
    ).toMatchObject([
      {
        line: 4,
        column: 1,
        rule: "prefer-derived",
        severity: "warning",
        message: "Declare doubled with $derived instead of setting it in an effect.",
      },
    ]);
  });
});

describe("svelte-ignore comments", () => {
  it("do not suppress these rules, and are still checked themselves", () => {
    expect(
      check(
        [
          "<script>",
          "let n = $state(0);",
          "let doubled = $state(0);",
          "// svelte-ignore state_referenced_locally",
          "const initial = n;",
          "// svelte-ignore state_referenced_locally",
          "$effect(() => { doubled = n * 2; });",
          "</script>",
          "{initial}{doubled}",
        ].join("\n"),
      ),
    ).toEqual([
      {
        line: 6,
        column: 1,
        rule: "no-unused-svelte-ignore",
        message: "Remove the unused svelte-ignore for state_referenced_locally.",
      },
      {
        line: 7,
        column: 1,
        rule: "prefer-derived",
        message: "Declare doubled with $derived instead of setting it in an effect.",
      },
    ]);
  });

  it("run beside unused-ignore checks in a component with a customRenderer", () => {
    expect(
      check(
        [
          '<svelte:options customRenderer="./renderer.js" />',
          "<script>$effect(() => { window.addEventListener('resize', f); });</script>",
          "<!-- svelte-ignore a11y_autofocus --><input autofocus />",
        ].join("\n"),
      ),
    ).toEqual([
      {
        line: 2,
        column: 25,
        rule: "require-effect-cleanup",
        message: "Return a cleanup function that removes this listener.",
      },
      {
        // A custom renderer has no DOM, so Svelte does not run its a11y checks.
        line: 3,
        column: 1,
        rule: "no-unused-svelte-ignore",
        message: "Remove the unused svelte-ignore for a11y_autofocus.",
      },
    ]);
  });
});
