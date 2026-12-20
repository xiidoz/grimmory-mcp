// ============================================================================
// The Grimmory versions the server is tested with: TESTED_GRIMMORY_VERSIONS in src/constants.ts, which the pinned
// image, CI and the README follow
// ============================================================================

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TESTED_GRIMMORY, TESTED_GRIMMORY_VERSIONS } from "../src/constants.js";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const image = (version: string) => `ghcr.io/grimmory-tools/grimmory:v${version}@sha256:`;

describe("the tested Grimmory versions", () => {
  it("are named oldest first", () => {
    expect(TESTED_GRIMMORY).toBe("v3.6.0 and v3.7.0");
  });

  it("pin the newest for the integration tests", () => {
    const newest = TESTED_GRIMMORY_VERSIONS.at(-1)!;

    expect(read("integration/compose.yaml")).toMatch(new RegExp(`\\$\\{GRIMMORY_IT_IMAGE:-${image(newest).replace(/\./g, "\\.")}[0-9a-f]{64}\\}`));
  });

  it("each run in CI's integration tests", () => {
    const ci = read(".github/workflows/ci.yml");

    for (const version of TESTED_GRIMMORY_VERSIONS.slice(0, -1)) {
      expect(ci).toContain(`- version: v${version}\n            image: ${image(version)}`);
    }
  });

  it("are the ones the README names", () => {
    expect(read("README.md")).toContain(`Tested with **Grimmory ${TESTED_GRIMMORY}**.`);
  });
});
