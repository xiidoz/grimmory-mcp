import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/**
 * The read tests expect Grimmory as the seed left it, so they run first; the tests of the write tools, under
 * tests/integration/write/, run after them. Within each group the files run in alphabetical order.
 */
class ReadsFirst extends BaseSequencer {
  override sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const writes = (file: TestSpecification) => (/[\\/]write[\\/]/.test(file.moduleId) ? 1 : 0);
    return Promise.resolve([...files].sort((a, b) => writes(a) - writes(b) || a.moduleId.localeCompare(b.moduleId)));
  }
}

// The integration tests: they need the instance that integration/run.mjs starts and seeds, so run them
// with `npm run test:integration`, not on their own.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    // The files share one Grimmory, so they run one after the other.
    fileParallelism: false,
    sequence: { sequencer: ReadsFirst },
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
