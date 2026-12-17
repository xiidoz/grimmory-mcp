# Integration stack: specification

Status: draft for review. Roadmap topic 3.

The unit tests check every tool against a fake Grimmory: they show that the server sends the requests it means to send, not that Grimmory answers them as the fake does. The integration stack closes that gap. It starts a real Grimmory in Docker, fills it with a library and accounts that are the same on every run, and calls every tool through the built server, as a client would.

## Goals

- **Reproducible.** Every run starts from nothing and builds the same instance: the same Grimmory and MariaDB images, the same books with the same metadata, the same accounts, libraries and settings. Nothing is kept between runs.
- **Clearly defined.** The instance is described in files in this repository: the compose file, the book generator and the seed. A test may rely on what these files say and on nothing else.
- **Safe.** It never touches a real library or a real server. It needs no network beyond pulling the images, and it switches off everything in Grimmory that would reach the internet.
- **The same locally and in CI.** One command runs it on a computer with Docker (Docker Desktop on Windows and macOS included) and in GitHub Actions.
- **Every tool, every role.** Each of the 52 tools is called at least once, and each write tool also with an account that lacks the permission.

Not goals, for now: sign-in methods other than a password (topic 4), OIDC, Kobo and OPDS, performance.

## Overview

```
integration/
  compose.yaml          Grimmory v3.6.0 and MariaDB 11.4
  library/              the book generator: writes the library into a folder
  seed.ts               sets up Grimmory over its API and writes the manifest
  run.mjs               up, seed, test, down
tests/integration/      the tests, a vitest project of its own
```

`npm run test:integration` runs it all: generate the library into a temporary folder, start the containers, wait until Grimmory is ready, seed it, run the tests, stop the containers and delete their data and the folder. `--keep` leaves the instance running for debugging.

## Containers

`integration/compose.yaml`, project name `grimmory-mcp-it`, so that it never meets other containers:

- **MariaDB 11.4**, the version Grimmory's own tests use, with its data on a tmpfs and Grimmory's fast test settings (`--innodb-flush-log-at-trx-commit=0 --innodb-doublewrite=0 --innodb-buffer-pool-size=256M`).
- **Grimmory v3.6.0** from `ghcr.io/grimmory-tools/grimmory`, pinned by digest. Settings:
  - `DATABASE_URL` with the UTC parameters Grimmory's default carries, `TZ=UTC`;
  - `FORCE_DISABLE_OIDC=true`;
  - `API_DOCS_ENABLED=true`, so a run can save the OpenAPI document of the version under test;
  - the generated library mounted at `/books`, an empty `/bookdrop`, `/app/data` on a tmpfs.
- Grimmory's port is published on 127.0.0.1 only, on a port chosen at start.
- Ready means: `GET /api/v1/healthcheck` answers 200 and its `data.version` is the expected version. Grimmory migrates its database before it answers, which takes up to a minute or two on a fresh database.

## The library

Generated, not committed: a script writes it into a folder on every run, byte for byte the same each time (fixed file dates, fixed order inside archives). A test compares the generated files with checksums kept in the repository, so a change to the generator is a visible change.

- **Content.** Real public-domain works: title, authors, year, series and the like as published, such as *Pride and Prejudice* by Jane Austen (1813). The text inside is a few generated paragraphs, so the files stay small and no text is downloaded.
- **Metadata where Grimmory reads it.** EPUB: the OPF (`dc:title`, `dc:creator` with role `aut`, `dc:subject`, `dc:language`, `dc:date`, ISBN identifiers, Calibre series). CBZ: `ComicInfo.xml` (Title, Series, Number, Writer, Genre, Year, LanguageISO). PDF: the Info dictionary. Each book has a cover image.
- **Formats.** EPUB, CBZ and PDF, written with Node.js alone. `.cbr` and `.cb7` are needed for the refusal of metadata writes that would convert them (see Open questions).
- **Cases the tools have to handle.** Several authors, an author with books in two libraries, a series with three volumes, books without ISBN, without cover or without language (Grimmory stores "en"), long titles, non-ASCII names (Fyodor Dostoyevsky as Фёдор Достоевский), the same title by two authors.
- **Two libraries** with their own folders:
  - *Reading*: never written to. The read tests run against it and can rely on every value.
  - *Workbench*: for write tests. Tools that change metadata, write files or move them act here only.

A manifest (`library.json`) lists every book with its file, format and expected metadata. The tests find books by title or file name, never by ID: Grimmory gives IDs in the order it walks the folders, which is not fixed.

## Seed

`seed.ts` sets the instance up through Grimmory's API, in this order:

1. Create the admin (`POST /api/v1/setup`) and sign in.
2. Switch off what reaches outside: every metadata provider, the metadata download for the bookdrop, automatic book search; leave writing to files, sidecars and moving files off (Grimmory's defaults).
3. Disable the scheduled tasks: the nightly rescan, recommendations and the two clean-ups.
4. Create the two libraries: one book per file, no folder watching.
5. Wait until each library holds as many books as the manifest says. Grimmory imports in the background and has no status endpoint, so the seed polls the book list.
6. Create the role accounts.
7. Create the state the read tests expect: shelves, read status, ratings, progress, notes and a review on known books.

The seed writes everything the tests need into `seed.json`: the address, the accounts and the IDs it created. Passwords are generated on every run and never written to the repository.

### Accounts

| Account | Grimmory permissions | Libraries |
|---|---|---|
| `admin` | Full Administrator Access | all |
| `reader` | none | Reading |
| `editor` | Edit Single Metadata | Reading, Workbench |
| `librarian` | Edit Single Metadata, Access Bulk Metadata Editor, Bulk Lock/Unlock Metadata, Manage Library, Delete Books, View User Reading Statistics | Reading, Workbench |
| `outsider` | Edit Single Metadata | Workbench |

Together they cover every row of the permission table in the README. `reader` shows what an account without permissions gets; `outsider` shows that books outside an account's libraries stay out of reach.

## Tests

- A vitest project of its own (`vitest.integration.config.ts`), run by `npm run test:integration`; `npm test` stays fast and needs no Docker.
- Each test starts the built server (`dist/index.js`) as the account it needs and talks to it over stdio with `@modelcontextprotocol/client`, like any client. A test of the Docker image is the same with `docker run`.
- One file per tool module, as in the unit tests. Files run one after the other: they share one Grimmory.
- Write tests leave the instance as they found it, or work on books of their own in Workbench, so that the order of the files does not matter.
- Settings that change Grimmory's behaviour for everyone, such as moving files after a metadata change, are switched on inside the test that needs them and back off in its `finally`.
- A test that changes files checks the result in the file itself (for an EPUB: the values in its OPF), not by checksum: Grimmory writes random IDs into EPUBs it changes.
- Known Grimmory limits are part of the setup, not left to chance: at most four wrong passwords per run (Grimmory blocks an address after five in 15 minutes), and no refresh of a session younger than two minutes (Grimmory does not accept the refresh token before then).

### Recorded answers

During a run, the server's requests and Grimmory's answers are recorded for chosen routes, with IDs and times replaced by placeholders. They are kept in `tests/fixtures/grimmory-3.6.0/`, and the fake Grimmory of the unit tests answers from them. A run that records different answers fails and shows the difference: the fake has drifted from the real Grimmory, or Grimmory has changed.

## CI

- A workflow of its own, `integration.yml`, on pull requests and on pushes to `main`, on Ubuntu (GitHub's Windows runners cannot run Linux containers).
- Steps: build, pull the pinned images, run `npm run test:integration`, keep Grimmory's log and the recorded answers as artifacts when something fails, remove everything.
- Expected time: two to four minutes for Grimmory to start and the library to import, plus the tests.
- Whether its check is required for merging: see Open questions.

## Delivered in steps

1. This specification.
2. Compose file, library generator, seed and `npm run test:integration` with one test that signs in and lists the libraries. `evaluation.xml` goes, as its questions assume a library nobody else has.
3. Tests for every tool and role, and the CI workflow.
4. Recorded answers, and the fake Grimmory answering from them.

## Open questions

1. **Required check.** Make the integration check required for merging from the start, or only once it has run reliably for a while? Proposal: not required at first.
2. **`.cbr` and `.cb7`.** No free tool writes RAR files, so a `.cbr` cannot be generated. A `.cb7` can be, with 7-Zip, which the Ubuntu runners have but Windows computers usually do not. Options: generate `.cb7` where 7-Zip is present and skip `.cbr`; or keep two small comic files in the repository (Grimmory's own tests have a `.cbr`, but Grimmory is AGPL-3.0). Proposal: `.cb7` through 7-Zip, test the `.cbr` refusal only in the unit tests.
3. **Audiobooks.** Generating `.m4b` or `.mp3` files needs ffmpeg. Proposal: leave audiobooks out until a tool needs them.
4. **New Grimmory versions.** Besides the pinned v3.6.0, a weekly run against Grimmory's latest release would show early what a new version breaks. Proposal: yes, as a scheduled workflow that opens an issue when it fails.
5. **Network isolation.** Grimmory's outgoing features are switched off by the seed. Running the stack on a Docker network without internet access as well would make that certain, but then the tests have to run in a container too, which makes local debugging harder. Proposal: switch off by settings only.
6. **Archive and PDF writing.** The generator needs to write ZIP files (EPUB, CBZ) and PDFs. Options: a small writer of our own (no new dependency; ZIP without compression and simple PDFs are short), or development dependencies such as `fflate` and `pdf-lib`. Proposal: our own.
