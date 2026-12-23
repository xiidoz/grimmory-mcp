// ============================================================================
// Skills: the folder skills/ and serving it (Grimmory is faked)
// ============================================================================

import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadServedSkills } from "../src/skills.js";
import { createHarness, type Harness } from "./helpers/fake-grimmory.js";

const FOLDER = fileURLToPath(new URL("../skills", import.meta.url));
const NAMES = ["grimmory-authors", "grimmory-insights", "grimmory-library", "grimmory-metadata", "grimmory-reading"];
const MISSING_TOOL =
  "If a tool named here is missing from your tool list, it is turned off in the server, was not allowed at the sign-in, " +
  "or needs a permission that the Grimmory account lacks. Tell the user so instead of working around it; " +
  "grimmory_get_sign_in_status shows the account's permissions.";

let h: Harness | undefined;
let temp: string | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
  if (temp) rmSync(temp, { recursive: true, force: true });
  temp = undefined;
  vi.restoreAllMocks();
});

/** What the server logs from now on. */
function watchLog(): () => string {
  const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  return () => write.mock.calls.map(([text]) => String(text)).join("");
}

function tempFolder(): string {
  temp = mkdtempSync(join(tmpdir(), "grimmory-mcp-skills-"));
  return temp;
}

describe("the skills folder", () => {
  it("holds one SKILL.md per skill and nothing else, since all of it is served", () => {
    const files = readdirSync(FOLDER, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => join(entry.parentPath, entry.name).slice(FOLDER.length + 1).split(sep).join("/"));

    expect(files.sort()).toEqual(NAMES.map((name) => `${name}/SKILL.md`));
  });

  it("holds only skills with a valid header", async () => {
    // Strict: a header that clients could not read fails here, where the server would only leave the skill out.
    const skills = await loadSkills(FOLDER, { strict: true });

    expect(skills.entries.map((entry) => entry.frontmatter.name)).toEqual(NAMES);
  });

  it.each(NAMES)("tells what it means when a tool of %s is missing", (name) => {
    expect(readFileSync(join(FOLDER, name, "SKILL.md"), "utf8").includes(MISSING_TOOL)).toBe(true);
  });
});

describe("serving the skills", () => {
  it("lists every skill and hands out its file", async () => {
    h = await createHarness({ skills: await loadServedSkills() });
    const client = new SkillsClient(h.mcp);

    const { skills } = await client.list();

    expect(skills.map((skill) => skill.uri)).toEqual(NAMES.map((name) => `skill://${name}/SKILL.md`));
    for (const skill of skills) {
      const file = await client.read(skill);
      expect(file.verified, skill.uri).toBe(true);
      expect(file.text).toBe(readFileSync(join(FOLDER, String(skill.frontmatter.name), "SKILL.md"), "utf8"));
    }
  });

  it("serves every skill in read-only mode too", async () => {
    h = await createHarness({ readOnly: true, skills: await loadServedSkills() });

    expect((await new SkillsClient(h.mcp).list()).skills).toHaveLength(NAMES.length);
  });

  it("serves the tools without skills when the folder is missing, and logs why", async () => {
    const log = watchLog();
    const folder = join(tempFolder(), "skills");

    const skills = await loadServedSkills(folder);
    h = await createHarness({ skills });

    expect(skills).toBeUndefined();
    // On one line: ENOENT, with the folder it looked for.
    expect(log()).toMatch(/\[grimmory-mcp:error\] The server starts without its skills: .*ENOENT.*skills/);
    expect(new SkillsClient(h.mcp).supported).toBe(false);
    expect((await h.mcp.listTools()).tools.length).toBeGreaterThan(0);
  });

  it("serves the tools without skills when the folder is empty, and logs it", async () => {
    const log = watchLog();
    const folder = tempFolder();

    expect(await loadServedSkills(folder)).toBeUndefined();
    expect(log()).toContain(`The server starts without its skills: there are none in ${folder}`);
  });

  it("leaves out a damaged skill, serves the others and logs which one it was", async () => {
    const log = watchLog();
    const folder = tempFolder();
    cpSync(join(FOLDER, "grimmory-reading"), join(folder, "grimmory-reading"), { recursive: true });
    mkdirSync(join(folder, "grimmory-library"));
    writeFileSync(join(folder, "grimmory-library", "SKILL.md"), "---\nname: grimmory-library\ndescription: Use for: books\n---\n");

    const skills = await loadServedSkills(folder);

    expect(skills?.entries.map((entry) => entry.frontmatter.name)).toEqual(["grimmory-reading"]);
    expect(log()).toMatch(/\[grimmory-mcp:error\] Skills: grimmory-library\/SKILL\.md: .*skipped/);
  });
});
