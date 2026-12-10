import { defineConfig } from "tsup";

const common = {
  target: "node18" as const,
  platform: "node" as const,
  shims: true,
  sourcemap: false,
  splitting: false,
  treeshake: true,
};

export default defineConfig([
  {
    ...common,
    entry: { index: "src/index.ts", register: "src/register.ts", claude: "src/claude.ts", bin: "src/bin.ts" },
    format: ["esm"],
    dts: { entry: { index: "src/index.ts" } },
    clean: true,
    splitting: true,
  },
  {
    ...common,
    entry: { index: "src/index.ts", register: "src/register-cjs.ts", claude: "src/claude.ts" },
    format: ["cjs"],
    dts: { entry: { index: "src/index.ts" } },
  },
]);
