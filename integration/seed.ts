/**
 * Sets up a fresh Grimmory through its API for the integration tests, and writes what the tests need to know
 * into a JSON file: the address, the accounts and the IDs it created.
 *
 *   node integration/seed.ts <grimmory-url> <seed-file>
 *
 * integration/run.mjs calls it once Grimmory answers. Passwords are made new on every run. The tests import what
 * the seed creates from here, and the evaluations how to add an account; only running this file seeds anything.
 */

import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** Where compose.yaml mounts the copy of the test set inside the container. */
const BOOKS = "/books";
const LIBRARIES = ["Reading", "Workbench"] as const;
type LibraryName = (typeof LIBRARIES)[number];
/** Grimmory imports in the background; a few minutes is plenty for the test set. */
const IMPORT_TIMEOUT_MS = 5 * 60_000;

/** Grimmory's address, from the command line or from an importer of request(). */
let url = "";
export function useGrimmory(address: string) {
  url = address;
}

// ---------------------------------------------------------------------------
// HTTP

/** A path below /api/v1/, or a whole path such as /api/magic-shelves for Grimmory's routes outside it. */
export async function request<T>(method: string, path: string, token: string | undefined, body?: unknown): Promise<T> {
  const route = path.startsWith("/") ? path : `/api/v1/${path}`;
  const response = await fetch(`${url}${route}`, {
    method,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route}: HTTP ${response.status} ${text.slice(0, 500)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

const password = () => randomBytes(18).toString("base64url");

function step(message: string) {
  console.log(`seed: ${message}`);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function signIn(username: string, secret: string): Promise<string> {
  const { accessToken } = await request<{ accessToken: string }>("POST", "auth/login", undefined, { username, password: secret });
  return accessToken;
}

// ---------------------------------------------------------------------------
// Steps

/** 1. The first account, made through the setup endpoint, is the administrator. */
async function createAdmin(): Promise<{ username: string; password: string }> {
  const { data: done } = await request<{ data: boolean }>("GET", "setup/status", undefined);
  if (done) throw new Error("Grimmory is already set up: the seed needs a fresh instance.");
  const admin = { username: "admin", password: password() };
  await request("POST", "setup", undefined, { ...admin, name: "Admin", email: "admin@example.com" });
  return admin;
}

/** Grimmory's metadata providers: each of them looks books up on the internet. */
const PROVIDERS = [
  "openLibrary",
  "amazon",
  "google",
  "goodReads",
  "hardcover",
  "comicvine",
  "ranobedb",
  "douban",
  "lubimyczytac",
  "audible",
  "appleBooks",
];

interface AppSettings {
  metadataProviderSettings?: Record<string, Record<string, unknown> | null>;
  metadataPublicReviewsSettings: Record<string, unknown>;
  koboSettings: Record<string, unknown>;
}

/**
 * 2. Switches off what would reach the internet, and keeps Grimmory from changing files on its own. Objects
 * replace the stored ones as a whole, so each is sent complete.
 */
async function switchOffOutside(token: string) {
  const settings = await request<AppSettings>("GET", "settings", token);
  const providers = Object.fromEntries(
    PROVIDERS.map((provider) => [provider, { ...settings.metadataProviderSettings?.[provider], enabled: false }]),
  );
  const format = { enabled: false, maxFileSizeInMb: 250 };
  await request("PUT", "settings", token, [
    { name: "METADATA_PROVIDER_SETTINGS", value: providers },
    { name: "METADATA_DOWNLOAD_ON_BOOKDROP", value: false },
    { name: "AUTO_BOOK_SEARCH", value: false },
    {
      name: "METADATA_PUBLIC_REVIEWS_SETTINGS",
      value: { ...settings.metadataPublicReviewsSettings, downloadEnabled: false, autoDownloadEnabled: false },
    },
    { name: "KOBO_SETTINGS", value: { ...settings.koboSettings, forwardToKoboStore: false } },
    {
      name: "METADATA_PERSISTENCE_SETTINGS",
      value: {
        saveToOriginalFile: { epub: format, pdf: format, cbx: format, audiobook: format },
        convertCbrCb7ToCbz: false,
        moveFilesToLibraryPattern: false,
        sidecarSettings: { enabled: false, writeOnUpdate: false, writeOnScan: false, includeCoverFile: false },
      },
    },
  ]);

  const stored = await request<AppSettings>("GET", "settings", token);
  const enabled = PROVIDERS.filter((provider) => stored.metadataProviderSettings?.[provider]?.enabled !== false);
  if (enabled.length > 0) throw new Error(`Metadata providers still enabled: ${enabled.join(", ")}`);
}

interface TaskInfo {
  taskType: string;
  cronSupported: boolean;
  cronConfig?: { enabled: boolean } | null;
}

/** 3. Disables the scheduled tasks, so that nothing rescans or cleans up while the tests run. */
async function disableScheduledTasks(token: string): Promise<string[]> {
  const tasks = await request<TaskInfo[]>("GET", "tasks", token);
  const scheduled = tasks.filter((task) => task.cronSupported && task.cronConfig?.enabled);
  for (const task of scheduled) {
    await request("PATCH", `tasks/${task.taskType}/cron`, token, { enabled: false });
  }
  return scheduled.map((task) => task.taskType);
}

/** 4. One book per file, no folder watching, metadata from the files themselves. */
async function createLibrary(token: string, name: LibraryName): Promise<{ id: number; path: string }> {
  const path = `${BOOKS}/${name}`;
  const library = await request<{ id: number }>("POST", "libraries", token, {
    name,
    icon: "book-open",
    iconType: "LUCIDE",
    paths: [{ path }],
    watch: false,
    organizationMode: "BOOK_PER_FILE",
    metadataSource: "EMBEDDED",
  });
  return { id: library.id, path };
}

/** 5. Grimmory imports in the background and has no status endpoint, so this polls the number of books. */
async function waitForImport(token: string, id: number, expected: number, name: string) {
  const deadline = Date.now() + IMPORT_TIMEOUT_MS;
  let count = -1;
  while (Date.now() < deadline) {
    const page = await request<{ page: { totalElements: number } }>("GET", `books/page?facet=library:${id}&size=1`, token);
    count = page.page.totalElements;
    if (count > expected) throw new Error(`${name} holds ${count} books, more than the ${expected} of the test set.`);
    if (count === expected) return;
    await sleep(1_000);
  }
  throw new Error(`${name} holds ${count} of ${expected} books after ${IMPORT_TIMEOUT_MS / 1000} s.`);
}

/**
 * Grimmory checks every 30 seconds whether the folders of each library can be read, and knows nothing of a library
 * before its first check. Wait for it, so that the tests and recordings find both libraries checked.
 */
async function waitForHealth(token: string, ids: number[]) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const health = await request<Record<string, boolean>>("GET", "libraries/health", token);
    if (ids.every((id) => String(id) in health)) return;
    await sleep(2_000);
  }
  throw new Error(`Grimmory has not checked the folders of libraries ${ids.join(", ")} after 90 s.`);
}

export type Role = "reader" | "editor" | "librarian" | "outsider";

/** 6. The role accounts: the permissions are Grimmory's, and each sees only the libraries named here. */
const ROLES: Record<Role, { permissions: string[]; libraries: LibraryName[] }> = {
  reader: { permissions: [], libraries: ["Reading"] },
  editor: { permissions: ["permissionEditMetadata"], libraries: ["Reading", "Workbench"] },
  librarian: {
    permissions: [
      "permissionEditMetadata",
      "permissionBulkEditMetadata",
      "permissionBulkLockUnlockMetadata",
      "permissionManageLibrary",
      "permissionDeleteBook",
      "permissionAccessUserStats",
      "permissionAccessLibraryStats",
    ],
    libraries: ["Reading", "Workbench"],
  },
  outsider: { permissions: ["permissionEditMetadata"], libraries: ["Workbench"] },
};

export async function createAccount(
  token: string,
  role: Role,
  libraries: Record<LibraryName, { id: number }>,
  username: string = role,
) {
  const account = { username, password: password() };
  const { permissions, libraries: names } = ROLES[role];
  await request("POST", "auth/register", token, {
    ...account,
    name: role[0]!.toUpperCase() + role.slice(1),
    email: `${username}@example.com`,
    ...Object.fromEntries(permissions.map((permission) => [permission, true])),
    selectedLibraries: names.map((name) => libraries[name].id),
  });
  // Proves the account can sign in before a test relies on it.
  await signIn(account.username, account.password);
  return account;
}

/** The books of a library, found by file name: Grimmory gives IDs in the order it walks the folders. */
export async function bookIds(token: string, library: LibraryName): Promise<Map<string, { id: number; fileId: number }>> {
  const books = await request<{ id: number; libraryName: string; primaryFile: { id: number; fileName: string } }[]>(
    "GET",
    "books",
    token,
  );
  return new Map(
    books
      .filter((book) => book.libraryName === library)
      .map((book) => [book.primaryFile.fileName, { id: book.id, fileId: book.primaryFile.id }]),
  );
}

function find(books: Map<string, { id: number; fileId: number }>, file: string) {
  const book = books.get(file);
  if (!book) throw new Error(`No book ${file} in the library.`);
  return book;
}

/** What one account has done with books: read status, finish date, sessions, rating, progress, notes, highlights and bookmarks. */
export interface Reading {
  status?: [file: string, status: string][];
  finished?: [file: string, moment: string][];
  sessions?: { file: string; start: string; minutes: number }[];
  rating?: [file: string, rating: number][];
  progress?: [file: string, percent: number][];
  notes?: { file: string; title: string; content: string }[];
  highlights?: { file: string; cfi: string; text: string; note: string; chapterTitle: string }[];
  bookmarks?: { file: string; cfi: string; title: string }[];
  shelf?: string[];
}

/**
 * 7. The state the read tests expect, all in Reading. `reader` reads and annotates two books; `librarian`, who may
 * see the statistics, has read two, given up on another and rated two. Admin keeps a public shelf of the Sherlock Holmes
 * novels and adds reviews, which Grimmory otherwise only downloads from a provider.
 */
export const READING: Partial<Record<Role, Reading>> = {
  reader: {
    status: [
      ["Pride and Prejudice.epub", "READ"],
      ["The Hound of the Baskervilles.epub", "READING"],
    ],
    rating: [["Pride and Prejudice.epub", 9]],
    progress: [["The Hound of the Baskervilles.epub", 40]],
    notes: [{ file: "Pride and Prejudice.epub", title: "Opening", content: "The first line sets the tone." }],
    highlights: [
      {
        file: "Pride and Prejudice.epub",
        cfi: "epubcfi(/6/10!/4/2/1:0)",
        text: "It is a truth universally acknowledged",
        note: "The first line",
        chapterTitle: "Chapter 1",
      },
    ],
    bookmarks: [{ file: "The Hound of the Baskervilles.epub", cfi: "epubcfi(/6/12!/4/2/1:0)", title: "The legend" }],
    shelf: ["Pride and Prejudice.epub"],
  },
  librarian: {
    status: [
      ["The Sign of the Four.epub", "READ"],
      ["The Art of War.pdf", "READ"],
      ["The Valley of Fear.epub", "ABANDONED"],
    ],
    // In Berlin, the first is finished in 2026.
    finished: [
      ["The Sign of the Four.epub", "2025-12-31T23:30:00Z"],
      ["The Art of War.pdf", "2025-06-15T12:00:00Z"],
    ],
    // In Berlin, at 23:30, at 00:30, at 02:30 before and after the clock went back from 03:00 to 02:00, and at 08:00.
    sessions: [
      { file: "The Sign of the Four.epub", start: "2025-10-25T21:30:00Z", minutes: 40 },
      { file: "The Sign of the Four.epub", start: "2025-10-25T22:30:00Z", minutes: 30 },
      { file: "The Sign of the Four.epub", start: "2025-10-26T00:30:00Z", minutes: 20 },
      { file: "The Sign of the Four.epub", start: "2025-10-26T01:30:00Z", minutes: 15 },
      { file: "The Valley of Fear.epub", start: "2025-10-27T07:00:00Z", minutes: 45 },
    ],
    // Of the two, only the first has a publication date and only the second a page count.
    rating: [
      ["The Sign of the Four.epub", 8],
      ["The Art of War.pdf", 6],
    ],
    progress: [["The Valley of Fear.epub", 25]],
  },
};

export const PUBLIC_SHELF = {
  name: "Sherlock Holmes",
  books: ["The Sign of the Four.epub", "The Hound of the Baskervilles.epub", "The Valley of Fear.epub"],
};
/**
 * Magic shelves, whose books are those that match their rules: one of the reader's own, and two of the admin's, one of
 * them public. Only admins may make one public in Grimmory versions after v3.7.0. `books` are the files of the Reading
 * library that match.
 */
export const MAGIC_SHELVES = [
  {
    account: "reader",
    name: "Short reads",
    isPublic: false,
    rules: { name: "", type: "group", join: "and", rules: [{ field: "pageCount", operator: "less_than", value: 10 }] },
    books: ["The Art of War.pdf", "Little Nemo in Slumberland 001.cbz"],
  },
  {
    account: "admin",
    name: "Detective stories",
    isPublic: true,
    rules: {
      name: "",
      type: "group",
      join: "and",
      rules: [
        { field: "categories", operator: "includes_any", value: ["Detective and mystery stories"] },
        {
          name: "",
          type: "group",
          join: "or",
          rules: [
            { field: "language", operator: "equals", value: "en-GB" },
            { field: "language", operator: "equals", value: "en-US" },
          ],
        },
      ],
    },
    books: ["The Sign of the Four.epub", "The Hound of the Baskervilles.epub", "The Valley of Fear.epub"],
  },
  {
    account: "admin",
    name: "War poetry",
    isPublic: false,
    rules: { name: "", type: "group", join: "and", rules: [{ field: "categories", operator: "includes_any", value: ["War poetry"] }] },
    books: ["Poetry - Wilfred Owen.epub"],
  },
] as const;

/** Two, so that the write tests can delete one and then all. */
export const REVIEWS = {
  file: "The Hound of the Baskervilles.epub",
  reviews: [
    {
      metadataProvider: "Amazon",
      reviewerName: "A. Reader",
      title: "A fine mystery",
      rating: 5,
      date: "2026-01-01T00:00:00Z",
      body: "Fog on the moor and a hound that will not leave the reader alone.",
    },
    {
      metadataProvider: "GoodReads",
      reviewerName: "B. Reader",
      title: "Too much moor",
      rating: 3,
      date: "2026-02-01T00:00:00Z",
      body: "Holmes is away for half the book.",
    },
  ],
};
/** A rating out of 5 stars, as a provider would give it, for a book that `librarian` rated as well. */
export const RATED_OUTSIDE = { file: "The Sign of the Four.epub", goodreadsRating: 4.5 };
/** A book whose similar books the seed waits for, as Grimmory computes them in the background. */
export const SIMILAR_TO = "The Sign of the Four.epub";

export async function applyReading(token: string, books: Map<string, { id: number; fileId: number }>, reading: Reading) {
  // Progress first: Grimmory sets a book with progress to READING, which would undo a status set before it.
  for (const [file, percent] of reading.progress ?? []) {
    const book = find(books, file);
    await request("POST", "books/progress", token, {
      bookId: book.id,
      fileProgress: { bookFileId: book.fileId, progressPercent: percent },
    });
  }
  for (const [file, status] of reading.status ?? []) {
    await request("POST", "books/status", token, { bookIds: [find(books, file).id], status });
  }
  // After the status, which sets the finish date of a book that becomes READ to now.
  for (const [file, dateFinished] of reading.finished ?? []) {
    await request("POST", "books/progress", token, { bookId: find(books, file).id, dateFinished });
  }
  for (const { file, start, minutes } of reading.sessions ?? []) {
    await request("POST", "reading-sessions", token, {
      bookId: find(books, file).id,
      bookType: "EPUB",
      startTime: start,
      endTime: new Date(Date.parse(start) + minutes * 60_000).toISOString(),
      durationSeconds: minutes * 60,
      startProgress: 0,
      endProgress: 10,
    });
  }
  for (const [file, rating] of reading.rating ?? []) {
    await request("PUT", "books/personal-rating", token, { ids: [find(books, file).id], rating });
  }
  for (const { file, ...note } of reading.notes ?? []) {
    await request("POST", "book-notes", token, { bookId: find(books, file).id, ...note });
  }
  for (const { file, ...highlight } of reading.highlights ?? []) {
    const bookId = find(books, file).id;
    await request("POST", "annotations", token, { bookId, color: "#FFFF00", style: "highlight", ...highlight });
  }
  for (const { file, ...bookmark } of reading.bookmarks ?? []) {
    await request("POST", "bookmarks", token, { bookId: find(books, file).id, ...bookmark });
  }
  if (reading.shelf) {
    // Every account starts with a shelf of its own, "Favorites".
    const [favorites] = await request<{ id: number }[]>("GET", "shelves", token);
    const bookIdsOnShelf = reading.shelf.map((file) => find(books, file).id);
    await request("POST", "books/shelves", token, {
      bookIds: bookIdsOnShelf,
      shelvesToAssign: [favorites!.id],
      shelvesToUnassign: [],
    });
  }
}

async function createReadingState(
  token: string,
  accounts: Record<"admin" | Role, { username: string; password: string }>,
) {
  const books = await bookIds(token, "Reading");

  const shelf = await request<{ id: number }>("POST", "shelves", token, {
    name: PUBLIC_SHELF.name,
    icon: "search",
    iconType: "LUCIDE",
    publicShelf: true,
  });
  await request("POST", "books/shelves", token, {
    bookIds: PUBLIC_SHELF.books.map((file) => find(books, file).id),
    shelvesToAssign: [shelf.id],
    shelvesToUnassign: [],
  });

  // Without REPLACE_WHEN_PROVIDED, Grimmory empties every field the request leaves out.
  await request("PUT", `books/${find(books, REVIEWS.file).id}/metadata?replaceMode=REPLACE_WHEN_PROVIDED`, token, {
    metadata: { bookReviews: REVIEWS.reviews },
    clearFlags: {},
  });
  await request("PUT", `books/${find(books, RATED_OUTSIDE.file).id}/metadata?replaceMode=REPLACE_WHEN_PROVIDED`, token, {
    metadata: { goodreadsRating: RATED_OUTSIDE.goodreadsRating },
    clearFlags: {},
  });

  for (const [role, reading] of Object.entries(READING) as [Role, Reading][]) {
    await applyReading(await signIn(accounts[role].username, accounts[role].password), books, reading);
  }

  const magicShelves: Record<string, number> = {};
  for (const { account, name, isPublic, rules } of MAGIC_SHELVES) {
    const owner = account === "admin" ? token : await signIn(accounts[account].username, accounts[account].password);
    const shelf = await request<{ id: number }>("POST", "/api/magic-shelves", owner, {
      name,
      icon: "sparkles",
      iconType: "LUCIDE",
      filterJson: JSON.stringify(rules),
      isPublic,
    });
    magicShelves[name] = shelf.id;
  }

  // Similar books come from a task that the seed disabled on its schedule; it runs once here.
  await request("POST", "tasks/start", token, {
    taskType: "UPDATE_BOOK_RECOMMENDATIONS",
    triggeredByCron: false,
    options: null,
  });
  const deadline = Date.now() + IMPORT_TIMEOUT_MS;
  const similarTo = find(books, SIMILAR_TO).id;
  while ((await request<unknown[]>("GET", `books/${similarTo}/recommendations?limit=1`, token)).length === 0) {
    if (Date.now() > deadline) throw new Error("Grimmory computed no similar books.");
    await sleep(1_000);
  }
  return { shelves: { [PUBLIC_SHELF.name]: shelf.id }, magicShelves };
}

/**
 * 8. Single sign-on with Dex, as dex.json sets it up. Grimmory names the accounts it makes after the e-mail address,
 * since Dex sends no preferred_username for its own accounts; they see the Reading library.
 */
interface DexConfig {
  issuer: string;
  staticClients: { id: string; secret: string }[];
  staticPasswords: { email: string }[];
}

/** The password whose bcrypt hash dex.json holds. */
const SSO_PASSWORD = "password";

async function turnOnSso(token: string, libraries: Record<LibraryName, { id: number }>) {
  const dex = JSON.parse(readFileSync(join(HERE, "dex.json"), "utf8")) as DexConfig;
  const client = dex.staticClients[0]!;
  const account = dex.staticPasswords[0]!;
  // Dex starts with Grimmory; the tests reach it at the same address as Grimmory does.
  const deadline = Date.now() + 60_000;
  for (;;) {
    const ready = await fetch(`${dex.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5_000) })
      .then((response) => response.ok)
      .catch(() => false);
    if (ready) break;
    if (Date.now() > deadline) throw new Error(`Dex did not answer at ${dex.issuer} within 60 s.`);
    await sleep(1_000);
  }
  await request("PUT", "settings", token, [
    {
      name: "OIDC_PROVIDER_DETAILS",
      value: {
        providerName: "Dex",
        clientId: client.id,
        issuerUri: dex.issuer,
        scopes: "openid profile email offline_access",
        claimMapping: { username: "email", name: "name", email: "email", groups: "groups" },
      },
    },
    { name: "OIDC_PROVIDER_CLIENT_SECRET", value: client.secret },
    {
      name: "OIDC_AUTO_PROVISION_DETAILS",
      value: { enableAutoProvisioning: true, defaultPermissions: [], defaultLibraryIds: [libraries.Reading.id] },
    },
    { name: "OIDC_ENABLED", value: true },
  ]);
  return { issuer: dex.issuer, email: account.email, username: account.email, password: SSO_PASSWORD };
}

// ---------------------------------------------------------------------------

async function main() {
  const [address, seedFile] = process.argv.slice(2);
  if (!address || !seedFile) {
    console.error("Usage: node integration/seed.ts <grimmory-url> <seed-file>");
    process.exit(2);
  }
  url = address;
  const manifest = JSON.parse(readFileSync(join(HERE, "library", "library.json"), "utf8")) as { books: { file: string }[] };
  const { data: health } = await request<{ data: { version: string } }>("GET", "healthcheck", undefined);

  const admin = await createAdmin();
  const token = await signIn(admin.username, admin.password);
  step(`signed in as ${admin.username} to Grimmory ${health.version}`);

  await switchOffOutside(token);
  step("switched off metadata providers, downloads, Kobo forwarding and writing to files");

  const disabled = await disableScheduledTasks(token);
  step(`disabled the scheduled tasks ${disabled.join(", ") || "(none were enabled)"}`);

  const libraries = {} as Record<LibraryName, { id: number; path: string }>;
  for (const name of LIBRARIES) {
    libraries[name] = await createLibrary(token, name);
  }
  // Grimmory scans one library after the other.
  for (const name of LIBRARIES) {
    const expected = manifest.books.filter((book) => book.file.startsWith(`${name}/`)).length;
    await waitForImport(token, libraries[name].id, expected, name);
    step(`${name} (ID ${libraries[name].id}) holds its ${expected} books`);
  }
  await waitForHealth(token, LIBRARIES.map((name) => libraries[name].id));
  step("Grimmory has checked the folders of both libraries");

  const accounts = { admin } as Record<"admin" | Role, { username: string; password: string }>;
  for (const role of Object.keys(ROLES) as Role[]) {
    accounts[role] = await createAccount(token, role, libraries);
  }
  step(`created the accounts ${Object.keys(accounts).join(", ")}`);

  const { shelves, magicShelves } = await createReadingState(token, accounts);
  step("created the shelves, reading state, notes, highlights, reviews and similar books the tests expect");

  const sso = await turnOnSso(token, libraries);
  step(`turned on single sign-on with Dex at ${sso.issuer}`);

  // The tests find books by their file in the test set, as library.json names them.
  const books: Record<string, number> = {};
  for (const library of LIBRARIES) {
    for (const [file, { id }] of await bookIds(token, library)) books[`${library}/${file}`] = id;
  }
  // and authors by name.
  const authors: Record<string, number> = {};
  const authorPage = await request<{ content: { id: number; name: string }[] }>(
    "GET",
    "authors/page?page=0&size=100&sort=name",
    token,
  );
  for (const { id, name } of authorPage.content) authors[name] = id;

  writeFileSync(
    seedFile,
    `${JSON.stringify({ url, version: health.version, accounts, roles: ROLES, libraries, books, authors, shelves, magicShelves, sso }, null, 2)}\n`,
  );
  step(`wrote ${seedFile}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(`seed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
