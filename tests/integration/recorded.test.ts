// ============================================================================
// Grimmory's answers compared with the recordings that the fake Grimmory answers from
// ============================================================================
//
// record.ts kept every request the servers sent in this run, with Grimmory's answer. For each recording in
// tests/fixtures/grimmory/, this test takes the first of them with the recording's account, method and path, and
// compares it with the recording: a difference means that the server sends something else, or that Grimmory
// answers something else. It runs after all other integration tests (see vitest.integration.config.ts).
//
// `npm run test:integration -- -u` writes this run's exchanges into the recordings instead. To record a new one,
// add a file with only account, method and path, and run with -u; add sortBy if Grimmory sends the list it answers,
// or a list in each of its items, in no fixed order. Each run also writes what it recorded to integration/.run/recorded/.
//
// The recordings are answers of the Grimmory version integration/compose.yaml pins. Against an older version that the
// server is still tested with, Grimmory answers what it answered then, so the comparison is left out. Against a newer
// one, such as a nightly image, fields that Grimmory added to an answer are named, and written to the file that
// GRIMMORY_IT_NEW_FIELDS names, but do not fail the run: a tool that they break fails its own test.

import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { RECORDINGS, withoutNewFields, type Recording } from "../helpers/recorded.js";
import { newerGrimmory, olderTestedGrimmory, readSeed, type AccountName } from "./helpers.js";
import type { Exchange } from "./record.js";

const ID_FIELD = /^(id|ids)$|Ids?$/;
/** Lists that Grimmory keeps in sets: their order follows the database's, which can differ between machines. */
const SET_FIELD = new Set([
  "categories",
  "tags",
  "moods",
  "pencillers",
  "inkers",
  "colorists",
  "letterers",
  "coverArtists",
  "editors",
  "characters",
  "teams",
  "locations",
]);
const DATE_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$/;

/** The path with the IDs that its placeholders stand for, such as books/12 for books/{book:<file>}. */
function resolve(path: string): string {
  const seed = readSeed();
  return path.replace(/\{(book|author|library|shelf):([^}]+)\}/g, (placeholder, kind: string, name: string) => {
    const id =
      kind === "book"
        ? seed.books[name]
        : kind === "author"
          ? seed.authors[name]
          : kind === "library"
            ? seed.libraries[name as keyof typeof seed.libraries]?.id
            : seed.shelves[name];
    if (id === undefined) throw new Error(`The seed has no ${kind} ${name}, which ${placeholder} names.`);
    return String(id);
  });
}

/** The exchange without the values that change from run to run (see tests/helpers/recorded.ts). */
function normalise(exchange: Exchange): Pick<Recording, "query" | "body" | "status" | "answer"> {
  const ids = new Map<string, Map<number, number>>();
  const number = (field: string, id: number) => {
    let numbers = ids.get(field);
    if (!numbers) ids.set(field, (numbers = new Map<number, number>()));
    if (!numbers.has(id)) numbers.set(id, numbers.size + 1);
    return numbers.get(id)!;
  };
  const text = (value: string, field: string) => {
    const match = DATE_TIME.exec(value);
    if (match) return `2026-01-01T00:00:00${match[3] ? "Z" : ""}`;
    return value
      .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "<token>")
      .replace(/eyJ[\w-]+/g, "<cursor>")
      .replace(/\bID:? (\d+)/g, (found: string, id: string) =>
        found.replace(id, String(number(`${field} ID`, Number(id)))),
      )
      .replace(/^([a-z]+):(\d+)$/, (_found, kind: string, id: string) =>
        `${kind}:${number(`${field} ${kind}`, Number(id))}`,
      );
  };
  const walk = (value: unknown, field: string): unknown => {
    if (Array.isArray(value)) {
      const items = value.map((item) => walk(item, `${field}[]`));
      return SET_FIELD.has(field.split(".").pop() ?? "") && items.every((item) => typeof item === "string")
        ? items.sort()
        : items;
    }
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          key === "password" ? "<password>" : walk(item, field ? `${field}.${key}` : key),
        ]),
      );
    }
    const key = field.replace(/\[\]/g, "").split(".").pop() ?? "";
    if (typeof value === "number" && ID_FIELD.test(key)) return number(field, value);
    // A query sends its IDs as text, such as ids=12.
    if (typeof value === "string" && field.startsWith("query.") && ID_FIELD.test(key) && /^\d+$/.test(value)) {
      return String(number(field, Number(value)));
    }
    if (typeof value === "string") return text(value, field);
    return value;
  };
  return {
    ...(Object.keys(exchange.query).length > 0 ? { query: walk(exchange.query, "query") as Recording["query"] } : {}),
    ...(exchange.body === undefined ? {} : { body: walk(exchange.body, "body") }),
    status: exchange.status,
    ...(exchange.answer === undefined ? {} : { answer: walk(exchange.answer, "") }),
  };
}

/**
 * The answer with its items, or those of its page, sorted by a field such as primaryFile.fileName; or, for a sortBy
 * such as books[].primaryFile.fileName, with the list of that name in each item sorted by the field after [].
 */
function sorted(answer: unknown, sortBy: string): unknown {
  const [list, inner] = sortBy.includes("[].") ? sortBy.split("[].") : [undefined, sortBy];
  const field = (item: unknown) =>
    String(inner.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], item));
  const byField = (items: unknown[]) => [...items].sort((a, b) => field(a).localeCompare(field(b)));
  const sort = (items: unknown[]) =>
    list === undefined
      ? byField(items)
      : items.map((item) => {
          const record = item as Record<string, unknown>;
          return Array.isArray(record[list]) ? { ...record, [list]: byField(record[list] as unknown[]) } : item;
        });
  if (Array.isArray(answer)) return sort(answer);
  const page = answer as { content?: unknown };
  if (Array.isArray(page?.content)) return { ...page, content: sort(page.content) };
  throw new Error(`sortBy ${sortBy} needs an answer that is a list or a page.`);
}

const run = dirname(process.env.GRIMMORY_IT_SEED ?? ".");
const exchanges = () =>
  readFileSync(join(run, "exchanges.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Exchange)
    .sort((a, b) => a.seq - b.seq);

describe.skipIf(olderTestedGrimmory())("the recordings", () => {
  const files = readdirSync(RECORDINGS).filter((file) => file.endsWith(".json")).sort();

  it.each(files)("match what Grimmory answered: %s", async (file) => {
    const stored = JSON.parse(readFileSync(join(RECORDINGS, file), "utf8")) as Recording;
    const { username } = readSeed().accounts[stored.account as AccountName];
    const path = resolve(stored.path);
    const exchange = exchanges().find(
      (candidate) => candidate.account === username && candidate.method === stored.method && candidate.path === path,
    );
    if (!exchange) throw new Error(`No test sent ${stored.method} ${stored.path} as ${stored.account} in this run.`);

    const { account, method, sortBy } = stored;
    const answer = sortBy ? sorted(exchange.answer, sortBy) : exchange.answer;
    const recorded: Recording = {
      account,
      method,
      path: stored.path,
      ...(sortBy ? { sortBy } : {}),
      ...normalise({ ...exchange, answer }),
    };
    const json = `${JSON.stringify(recorded, null, 2)}\n`;
    mkdirSync(join(run, "recorded"), { recursive: true });
    writeFileSync(join(run, "recorded", file), json);
    if (!newerGrimmory()) return expect(json).toMatchFileSnapshot(join(RECORDINGS, file));

    const known = withoutNewFields(recorded.answer, stored.answer);
    if (known.fields.length > 0) {
      const added = `${method} ${stored.path}: ${known.fields.join(", ")}`;
      console.log(`New in Grimmory's answer to ${added}`);
      if (process.env.GRIMMORY_IT_NEW_FIELDS) appendFileSync(process.env.GRIMMORY_IT_NEW_FIELDS, `${added}\n`);
    }
    const compared = { ...recorded, ...(recorded.answer === undefined ? {} : { answer: known.answer }) };
    await expect(`${JSON.stringify(compared, null, 2)}\n`).toMatchFileSnapshot(join(RECORDINGS, file));
  });
});
