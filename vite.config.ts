import { defineConfig } from "vite-plus";

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  pack: {
    clean: true,
    dts: {
      generator: "tsgo",
      entry: ["src/index.ts", "src/oxlint.ts"],
    },
    entry: ["src/index.ts", "src/oxlint.ts", "src/cli.ts"],
    exports: false,
    fixedExtension: true,
    format: ["esm"],
    platform: "node",
    sourcemap: true,
    target: ["node20.19"],
  },
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  test: {
    globalSetup: ["tests/pack.ts"],
    include: ["tests/**/*.test.ts"],
  },
});
