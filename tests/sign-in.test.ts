// ============================================================================
// Sign-in status, and tools that answer while the sign-in fails (fetch is stubbed)
// ============================================================================

import { afterEach, describe, expect, it } from "vitest";
import { GrimmoryClient } from "../src/services/grimmory-client.js";
import { BASE_URL, apiError, createHarness, type Harness } from "./helpers/fake-grimmory.js";
import type { SignInStatus } from "../src/services/grimmory-client.js";

let h: Harness | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("grimmory_get_sign_in_status", () => {
  it("reports the sign-in in JSON", async () => {
    h = await createHarness();

    const result = await h.call("grimmory_get_sign_in_status", { response_format: "json" });

    expect(result.isError).toBe(false);
    expect(result.json<SignInStatus>()).toMatchObject({
      url: BASE_URL,
      method: "password",
      username: "reader",
      signedInAs: "reader",
      last: { what: "sign-in", ok: true },
      proxyHeaders: [],
    });
  });

  it("explains a refused sign-in in markdown, and the pause before the next one", async () => {
    h = await createHarness();
    h.fake.on("POST", "/api/v1/auth/login", apiError(401, "Invalid credentials"));

    const result = await h.call("grimmory_get_sign_in_status", { response_format: "markdown" });

    expect(result.isError).toBe(false);
    expect(result.text).toContain(`- **Grimmory:** ${BASE_URL}`);
    expect(result.text).toContain("- **Signs in with:** the password in GRIMMORY_PASSWORD");
    expect(result.text).toContain("- **Signed in:** no");
    expect(result.text).toMatch(/- \*\*Last sign-in:\*\* failed, .*: Sign-in failed \(401\): Invalid credentials\./);
    expect(result.text).toMatch(/- \*\*Next try:\*\* not before /);
  });

  it("names the wrong settings", async () => {
    h = await createHarness({ client: GrimmoryClient.unusable("Set GRIMMORY_PASSWORD or GRIMMORY_PASSWORD_FILE, not both.") });

    const result = await h.call("grimmory_get_sign_in_status", { response_format: "markdown" });

    expect(result.text).toContain("- **Settings:** wrong, so this server sends nothing to Grimmory: Set GRIMMORY_PASSWORD");
    expect(h.fake.requests).toHaveLength(0);
  });
});

describe("tools while the sign-in fails", () => {
  it("answer with the reason a password was refused, and do not try again during the pause", async () => {
    h = await createHarness();
    h.fake.on("POST", "/api/v1/auth/login", apiError(401, "Invalid credentials"));

    const first = await h.call("grimmory_list_libraries");
    const second = await h.call("grimmory_list_shelves");

    expect(first.isError).toBe(true);
    expect(first.text).toContain("Sign-in failed (401): Invalid credentials.");
    expect(second.isError).toBe(true);
    expect(second.text).toMatch(/tries to sign in again in 15 minute\(s\) at the earliest/);
    expect(h.fake.requests.filter((r) => r.path === "/api/v1/auth/login")).toHaveLength(1);
  });

  it("answer with the wrong settings, and send nothing", async () => {
    h = await createHarness({ client: GrimmoryClient.unusable("Missing required environment variables: GRIMMORY_URL.") });

    const read = await h.call("grimmory_list_libraries");
    const write = await h.call("grimmory_delete_note", { noteId: 1 });

    for (const result of [read, write]) {
      expect(result.isError).toBe(true);
      expect(result.text).toContain("its settings are wrong: Missing required environment variables: GRIMMORY_URL.");
    }
    expect(h.fake.requests).toHaveLength(0);
  });
});
