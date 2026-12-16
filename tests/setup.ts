/**
 * Vitest global setup — runs once before all test suites.
 *
 * Sets deterministic environment variables so tests never hit real
 * Grimmory instances and are fully reproducible. Tests that make requests
 * stub `fetch` (see helpers/fake-grimmory.ts).
 */

process.env.GRIMMORY_URL = "http://localhost:8080";
process.env.GRIMMORY_USERNAME = "reader";
process.env.GRIMMORY_PASSWORD = "testpassword";
delete process.env.GRIMMORY_EMAIL;
delete process.env.GRIMMORY_MCP_ENABLE_TOOLS;
