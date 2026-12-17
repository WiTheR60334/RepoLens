import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";

const serverOnlyImports = {
  patterns: [
    {
      group: ["@/server/*", "server-only", "pg", "drizzle-orm", "drizzle-orm/*"],
      message:
        "Client-safe modules must not import server code. Move the logic to src/server and pass data in as props.",
    },
  ],
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  prettier,
  {
    rules: {
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { fixStyle: "inline-type-imports" },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    // Keep the client/server boundary explicit: shared helpers, UI primitives
    // and layout chrome can be bundled for the browser.
    files: [
      "src/lib/**/*.{ts,tsx}",
      "src/components/ui/**/*.{ts,tsx}",
      "src/components/layout/**/*.{ts,tsx}",
    ],
    rules: { "no-restricted-imports": ["error", serverOnlyImports] },
  },
  {
    // Nothing outside src/server may read process.env directly; use
    // getServerEnv() so every value is validated.
    files: ["app/**/*.{ts,tsx}", "src/components/**/*.{ts,tsx}", "src/lib/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "process",
          property: "env",
          message: "Read configuration through getServerEnv() in src/server/env.ts.",
        },
      ],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "drizzle/meta/**"]),
]);

export default eslintConfig;
