import { defineConfig } from "vitest/config";

// The integration tests: they need the instance that integration/run.mjs starts and seeds, so run them
// with `npm run test:integration`, not on their own.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    // The files share one Grimmory, so they run one after the other.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
