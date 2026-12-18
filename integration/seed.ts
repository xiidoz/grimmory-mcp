/**
 * Sets up a fresh Grimmory through its API for the integration tests, and writes what the tests need to know
 * into a JSON file: the address, the accounts and the IDs it created.
 *
 *   node integration/seed.ts <grimmory-url> <seed-file>
 *
 * integration/run.mjs calls it once Grimmory answers. Passwords are made new on every run.
 */

import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** Where compose.yaml mounts the copy of the test set inside the container. */
const BOOKS = "/books";
const LIBRARIES = ["Reading", "Workbench"] as const;
type LibraryName = (typeof LIBRARIES)[number];
/** Grimmory imports in the background; a few minutes is plenty for the test set. */
const IMPORT_TIMEOUT_MS = 5 * 60_000;

const [url, seedFile] = process.argv.slice(2);
if (!url || !seedFile) {
  console.error("Usage: node integration/seed.ts <grimmory-url> <seed-file>");
  process.exit(2);
}

// ---------------------------------------------------------------------------
// HTTP

async function request<T>(method: string, path: string, token: string | undefined, body?: unknown): Promise<T> {
  const response = await fetch(`${url}/api/v1/${path}`, {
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
  if (!response.ok) throw new Error(`${method} /api/v1/${path}: HTTP ${response.status} ${text.slice(0, 500)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

const password = () => randomBytes(18).toString("base64url");

function step(message: string) {
  console.log(`seed: ${message}`);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function signIn(username: string, secret: string): Promise<string> {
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

type Role = "reader" | "editor" | "librarian" | "outsider";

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
    ],
    libraries: ["Reading", "Workbench"],
  },
  outsider: { permissions: ["permissionEditMetadata"], libraries: ["Workbench"] },
};

async function createAccount(token: string, role: Role, libraries: Record<LibraryName, { id: number }>) {
  const account = { username: role, password: password() };
  const { permissions, libraries: names } = ROLES[role];
  await request("POST", "auth/register", token, {
    ...account,
    name: role[0]!.toUpperCase() + role.slice(1),
    email: `${role}@example.com`,
    ...Object.fromEntries(permissions.map((permission) => [permission, true])),
    selectedLibraries: names.map((name) => libraries[name].id),
  });
  // Proves the account can sign in before a test relies on it.
  await signIn(account.username, account.password);
  return account;
}

// ---------------------------------------------------------------------------

async function main() {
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

  const accounts = { admin } as Record<"admin" | Role, { username: string; password: string }>;
  for (const role of Object.keys(ROLES) as Role[]) {
    accounts[role] = await createAccount(token, role, libraries);
  }
  step(`created the accounts ${Object.keys(accounts).join(", ")}`);

  writeFileSync(seedFile!, `${JSON.stringify({ url, version: health.version, accounts, libraries }, null, 2)}\n`);
  step(`wrote ${seedFile}`);
}

main().catch((error: unknown) => {
  console.error(`seed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
