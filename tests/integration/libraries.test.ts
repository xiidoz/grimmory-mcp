// ============================================================================
// Library tools against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterEach, describe, expect, it } from "vitest";
import type { PathCollisionReport } from "../../src/services/response-formatter.js";
import { connectAs, readManifest, readSeed, type Connection } from "./helpers.js";

interface LibraryJson {
  content: { id: number; name: string }[];
}

let connection: Connection | undefined;

afterEach(async () => {
  await connection?.close();
  connection = undefined;
});

describe("grimmory_list_libraries", () => {
  it("lists both libraries to the administrator", async () => {
    connection = await connectAs("admin");

    const result = await connection.call("grimmory_list_libraries");

    expect(result.isError, result.text).toBe(false);
    const { libraries } = readSeed();
    expect(result.json<LibraryJson>().content.map(({ id, name }) => ({ id, name })).sort((a, b) => a.id - b.id)).toEqual([
      { id: libraries.Reading.id, name: "Reading" },
      { id: libraries.Workbench.id, name: "Workbench" },
    ]);
  });

  it("lists only the libraries an account is given", async () => {
    connection = await connectAs("reader");

    const result = await connection.call("grimmory_list_libraries");

    expect(result.isError, result.text).toBe(false);
    expect(result.json<LibraryJson>().content.map((library) => library.name)).toEqual(["Reading"]);
  });

  it("holds every book of the test set", async () => {
    connection = await connectAs("admin");
    const manifest = readManifest();

    for (const name of ["Reading", "Workbench"] as const) {
      const result = await connection.call("grimmory_list_books", { libraryId: readSeed().libraries[name].id });
      expect(result.isError, result.text).toBe(false);
      const expected = manifest.books.filter((book) => book.file.startsWith(`${name}/`)).length;
      expect(result.json<{ page: { totalElements: number } }>().page.totalElements, name).toBe(expected);
    }
  });
});

describe("grimmory_get_library", () => {
  it("returns a library with its folder", async () => {
    connection = await connectAs("admin");
    const { Reading } = readSeed().libraries;

    const result = await connection.call("grimmory_get_library", { libraryId: Reading.id });

    expect(result.isError, result.text).toBe(false);
    expect(result.json()).toMatchObject({ id: Reading.id, name: "Reading", paths: [{ path: Reading.path }] });
  });

  it("refuses a library the account is not given", async () => {
    connection = await connectAs("reader");

    const result = await connection.call("grimmory_get_library", { libraryId: readSeed().libraries.Workbench.id });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/is not assigned to this account/);
  });
});

describe("grimmory_find_path_collisions", () => {
  it("goes through only the libraries the account can see, and finds no paths in common in the test set", async () => {
    connection = await connectAs("outsider");

    const result = await connection.call("grimmory_find_path_collisions");

    expect(result.isError, result.text).toBe(false);
    const report = result.json<PathCollisionReport>();
    expect(report.libraries.map((library) => library.libraryId)).toEqual([readSeed().libraries.Workbench.id]);
    expect(report.books).toBe(readManifest().books.filter((book) => book.file.startsWith("Workbench/")).length);
    expect(report).toMatchObject({ shared: [], collisions: [], unpredicted: [] });
  });
});
