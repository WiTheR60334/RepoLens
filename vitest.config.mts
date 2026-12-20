import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const src = fileURLToPath(new URL("./src", import.meta.url));
const serverOnlyStub = fileURLToPath(
  new URL("./tests/stubs/server-only.ts", import.meta.url),
);

const shared = {
  resolve: {
    alias: {
      "@": src,
      // `server-only` throws outside a React Server Components bundle.
      // Tests run server modules directly, so it is replaced with a no-op.
      "server-only": serverOnlyStub,
    },
  },
};

export default defineConfig({
  test: {
    projects: [
      {
        ...shared,
        test: {
          name: "unit",
          environment: "node",
          include: ["tests/unit/**/*.test.ts"],
        },
      },
      {
        ...shared,
        test: {
          name: "integration",
          environment: "node",
          include: ["tests/integration/**/*.test.ts"],
          // Integration tests share one database, so run files one at a time.
          fileParallelism: false,
          testTimeout: 20_000,
          hookTimeout: 30_000,
        },
      },
      {
        ...shared,
        test: {
          // Against a running server: E2E_BASE_URL=... npm run test:e2e.
          name: "e2e",
          environment: "node",
          include: ["tests/e2e/**/*.e2e.ts"],
          fileParallelism: false,
          testTimeout: 30_000,
        },
      },
      {
        ...shared,
        test: {
          // Evaluation runs (npm run eval:duplicates); not part of npm test.
          name: "eval",
          environment: "node",
          include: ["eval/**/*.eval.ts"],
          fileParallelism: false,
        },
      },
    ],
  },
});
