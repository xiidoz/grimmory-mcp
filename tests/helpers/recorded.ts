/**
 * Grimmory's answers as the integration tests recorded them from a real Grimmory, one file each in
 * tests/fixtures/grimmory/. The fake Grimmory and the factories answer from them, so the unit tests see what
 * Grimmory sends; every integration run checks that Grimmory still answers the same
 * (tests/integration/recorded.test.ts).
 *
 * The recordings hold no values that change from run to run: the IDs of each field, also those that a query sends, are
 * numbered from 1 in the order they appear, times are 2026-01-01T00:00:00, tokens, cursors and passwords are placeholders, and the lists that
 * Grimmory keeps in sets, such as categories, are sorted.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const RECORDINGS = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "grimmory");

/** A request that the server sent to Grimmory during an integration run, and Grimmory's answer. */
export interface Recording {
  /** The account the server was signed in as, one of the seed's. */
  account: string;
  method: string;
  /**
   * The path below /api/v1/, or the whole path of a route outside it, such as /api/magic-shelves. `{book:<file>}`, `{author:<name>}`, `{library:<name>}` and `{shelf:<name>}` stand for
   * the IDs that the seed made or found, such as `books/{book:Reading/Pride and Prejudice.epub}`.
   */
  path: string;
  /**
   * For an answer that is a list, or a page of one, in an order that Grimmory does not fix: the field the recording
   * sorts its items by, such as reviewerName or primaryFile.fileName. For a list in each item, its name, [] and the
   * field, such as books[].primaryFile.fileName.
   */
  sortBy?: string;
  query?: Record<string, string | string[]>;
  body?: unknown;
  status: number;
  /** The answer's JSON or text; missing when Grimmory sent none. */
  answer?: unknown;
}

/** The recording tests/fixtures/grimmory/<name>.json. */
export function recording(name: string): Recording {
  return JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), "utf8")) as Recording;
}

/** The answer of a recording, a new copy on every call; T is the shape the caller expects. */
export function recordedAnswer<T>(name: string): T {
  return recording(name).answer as T;
}

/**
 * An answer without the fields that its recording lacks, and the paths of those fields, such as
 * userSettings.sidebarLayout. Every other difference stays: a field that is gone, or that holds something else.
 */
export function withoutNewFields(answer: unknown, recorded: unknown): { answer: unknown; fields: string[] } {
  const fields = new Set<string>();
  const walk = (value: unknown, before: unknown, path: string): unknown => {
    if (Array.isArray(value) && Array.isArray(before)) {
      return (value as unknown[]).map((item, index) => (index < before.length ? walk(item, before[index], `${path}[]`) : item));
    }
    if (!isRecord(value) || !isRecord(before)) return value;
    const kept: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const field = path ? `${path}.${key}` : key;
      if (Object.hasOwn(before, key)) kept[key] = walk(item, before[key], field);
      else fields.add(field);
    }
    return kept;
  };
  return { answer: walk(answer, recorded, ""), fields: [...fields] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
