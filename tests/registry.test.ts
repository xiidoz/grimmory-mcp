// ============================================================================
// server.json: the server's entry in the MCP Registry
// (compared with the files it has to agree with; the registry is not contacted)
// ============================================================================

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

interface Setting {
  name: string;
  isRequired?: boolean;
  isSecret?: boolean;
}

interface Package {
  registryType: string;
  identifier: string;
  version?: string;
  environmentVariables: Setting[];
}

const entry = JSON.parse(read("server.json")) as {
  name: string;
  version: string;
  repository: { url: string };
  packages: Package[];
};
const pkg = JSON.parse(read("package.json")) as {
  name: string;
  version: string;
  mcpName: string;
  repository: { url: string };
};

function packageOf(type: string): Package {
  const found = entry.packages.find((one) => one.registryType === type);
  if (!found) throw new Error(`server.json names no ${type} package`);
  return found;
}

/** The JSONPath of every string that holds the version, such as `$.packages[0].version`. */
function versionPaths(value: unknown, path = "$"): string[] {
  if (typeof value === "string") return value.includes(entry.version) ? [path] : [];
  if (Array.isArray(value)) return value.flatMap((item, index) => versionPaths(item, `${path}[${index}]`));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) => versionPaths(item, `${path}.${key}`));
}

describe("server.json", () => {
  it("has the name that the npm package and the image carry", () => {
    // The registry reads the image's label, so it has to be in the last stage.
    const lastStage = read("Dockerfile").split(/^FROM /m).at(-1) ?? "";
    const label = /io\.modelcontextprotocol\.server\.name="([^"]*)"/.exec(lastStage)?.[1];

    expect(entry.name).toBe("io.github.xiidoz/grimmory-mcp");
    expect({ npm: pkg.mcpName, image: label }).toEqual({ npm: entry.name, image: entry.name });
  });

  it("names the npm package and the image of this version", () => {
    const npm = packageOf("npm");

    expect(entry.version).toBe(pkg.version);
    expect({ name: npm.identifier, version: npm.version }).toEqual({ name: pkg.name, version: pkg.version });
    expect(packageOf("oci").identifier).toBe(`ghcr.io/xiidoz/grimmory-mcp:${pkg.version}`);
  });

  it("has release-please write the version wherever it stands", () => {
    const config = JSON.parse(read("release-please-config.json")) as {
      packages: { ".": { "extra-files": (string | { path: string; jsonpath: string })[] } };
    };
    const written = config.packages["."]["extra-files"].flatMap((file) =>
      typeof file === "object" && file.path === "server.json" ? [file.jsonpath] : [],
    );

    expect(written.sort()).toEqual(versionPaths(entry).sort());
  });

  it("points at the repository in package.json", () => {
    expect(`git+${entry.repository.url}.git`).toBe(pkg.repository.url);
  });

  it("offers the same settings for the npm package and the image, all of them in the README", () => {
    const settings = packageOf("npm").environmentVariables;
    const documented = [...read("README.md").matchAll(/^\| `(\w+)` \|/gm)].map((match) => match[1]);

    expect(packageOf("oci").environmentVariables).toEqual(settings);
    expect(documented).toEqual(expect.arrayContaining(settings.map((setting) => setting.name)));
  });

  it("requires the address alone, and marks the secrets", () => {
    const settings = packageOf("npm").environmentVariables;
    const names = (key: "isRequired" | "isSecret") => settings.filter((one) => one[key]).map((one) => one.name);

    expect(names("isRequired")).toEqual(["GRIMMORY_URL"]);
    expect(names("isSecret")).toEqual(["GRIMMORY_PASSWORD", "GRIMMORY_HEADERS"]);
  });
});
