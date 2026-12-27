import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// "kairotron" must resolve to the source, mirroring the tsconfig path map.
// Without the alias, Vite resolves the self-reference through package.json
// "exports" → bin/ — a gitignored build directory that is stale locally (and
// absent in CI), so tests would silently run against an old compiled engine.
const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      kairotron: path.join(root, "src/index.ts"),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
  },
});
