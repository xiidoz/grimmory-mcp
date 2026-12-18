// ============================================================================
// Sidecar files written and read by a real Grimmory, after the read tests
// ============================================================================

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accounts, bookId, changeSetting, readSeed } from "../helpers.js";

interface PersistenceSettings {
  sidecarSettings: { enabled: boolean };
}

const BOOK = "Workbench/Northanger Abbey.epub";

const as = accounts();
afterAll(() => as.close());


async function status(file: string): Promise<string> {
  const result = await as.call("editor", "grimmory_get_sidecar_status", { bookId: bookId(file) });
  expect(result.isError, result.text).toBe(false);
  return result.json<{ status: string }>().status;
}

describe("while sidecar files are off", () => {
  it("the export tools refuse, as Grimmory would write nothing", async () => {
    for (const [tool, args] of [
      ["grimmory_export_sidecar", { bookId: bookId(BOOK) }],
      ["grimmory_bulk_export_sidecar", { libraryId: readSeed().libraries.Workbench.id }],
    ] as const) {
      const result = await as.call("editor", tool, args);
      expect(result.isError, tool).toBe(true);
      expect(result.text).toMatch(/Sidecar files are turned off in Grimmory/);
    }
    expect(await status(BOOK)).toBe("MISSING");
  });
});

// The seed leaves sidecar files off, as Grimmory's defaults have them.
describe("with sidecar files on", () => {
  let restore: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    restore = await changeSetting<PersistenceSettings>(
      "METADATA_PERSISTENCE_SETTINGS",
      "metadataPersistenceSettings",
      (settings) => ({ ...settings, sidecarSettings: { ...settings.sidecarSettings, enabled: true } }),
    );
  });
  afterAll(() => restore?.());

  it("grimmory_export_sidecar writes a book's sidecar file, which import_sidecar reads back", async () => {
    const exported = await as.call("editor", "grimmory_export_sidecar", { bookId: bookId(BOOK) });
    expect(exported.isError, exported.text).toBe(false);
    expect(await status(BOOK)).toBe("IN_SYNC");

    const sidecar = await as.call("editor", "grimmory_get_sidecar", { bookId: bookId(BOOK) });
    expect(sidecar.isError, sidecar.text).toBe(false);
    expect(sidecar.json()).toMatchObject({ metadata: { title: "Northanger Abbey", authors: ["Jane Austen"] } });

    const imported = await as.call("editor", "grimmory_import_sidecar", { bookId: bookId(BOOK) });
    expect(imported.isError, imported.text).toBe(false);
  });

  it("grimmory_bulk_export_sidecar and bulk_import_sidecar go through a whole library", async () => {
    const libraryId = readSeed().libraries.Workbench.id;

    const exported = await as.call("editor", "grimmory_bulk_export_sidecar", { libraryId });
    expect(exported.isError, exported.text).toBe(false);
    expect(await status("Workbench/The Tell-Tale Heart.mp3")).toBe("IN_SYNC");

    const imported = await as.call("editor", "grimmory_bulk_import_sidecar", { libraryId });
    expect(imported.isError, imported.text).toBe(false);
    expect(imported.text).toMatch(/Imported sidecar files in "Workbench"/);
  });

  it("the sidecar tools are refused without the Edit Single Metadata permission", async () => {
    const bookOfReader = bookId("Reading/Pride and Prejudice.epub");
    const libraryOfReader = readSeed().libraries.Reading.id;

    for (const [tool, args] of [
      ["grimmory_export_sidecar", { bookId: bookOfReader }],
      ["grimmory_import_sidecar", { bookId: bookOfReader }],
      ["grimmory_bulk_export_sidecar", { libraryId: libraryOfReader }],
      ["grimmory_bulk_import_sidecar", { libraryId: libraryOfReader }],
    ] as const) {
      const result = await as.call("reader", tool, args);
      expect(result.isError, tool).toBe(true);
      expect(result.text, tool).toMatch(/with 403/);
    }
  });
});
