import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { checkSvelte } from "svelte-policy";

const source = "<!-- svelte-ignore a11y_autofocus --><p>X</p>";
assert.deepEqual(
  checkSvelte(source).map(({ rule }) => rule),
  ["no-unused-svelte-ignore"],
);

const runes = `<script>
  let n = $state(0);
  let doubled = $state(0);
  const next = $derived.by(() => { n++; return n; });
  $effect(() => { doubled = n * 2; });
  $effect(() => { window.addEventListener("resize", () => {}); });
</script>
{next}{doubled}`;
assert.deepEqual(
  checkSvelte(runes).map(({ line, rule, severity }) => [line, rule, severity]),
  [
    [4, "no-state-mutation-in-derived", "error"],
    [5, "prefer-derived", "warning"],
    [6, "require-effect-cleanup", "error"],
  ],
);

function expectViolation(command, ...args) {
  const result = spawnSync(`node_modules/.bin/${command}`, args, { encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr || result.stdout);
  return result.stdout;
}

writeFileSync("Probe.svelte", source);
assert.match(
  expectViolation("svelte-policy", "Probe.svelte"),
  /Probe\.svelte:1:1 error no-unused-svelte-ignore/,
);

writeFileSync(
  ".oxlintrc.json",
  JSON.stringify({
    jsPlugins: ["svelte-policy/oxlint"],
    rules: { "svelte-policy/no-svelte-internal": "error" },
  }),
);
writeFileSync("probe.ts", 'export { effect } from "svelte/internal/client";');
const { diagnostics } = JSON.parse(expectViolation("oxlint", "--format", "json", "probe.ts"));
assert.deepEqual(
  diagnostics.map(({ code }) => code),
  ["svelte-policy(no-svelte-internal)"],
);
