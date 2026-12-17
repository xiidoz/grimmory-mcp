# Roadmap

This fork works on Grimmory MCP in topic branches. Fixes that upstream could take are kept small, so they can be offered back as pull requests.

## Workflow

- `main` mirrors upstream's `main` and is not changed here.
- `next` is the integration branch and the fork's default branch, so Dependabot reads its configuration from it: the version to install until the work lands upstream or the fork makes releases.
- Every topic branch starts from `next` (the first one from upstream's `main`) and is merged back into `next` with a merge commit once its tests pass.
- Commits follow Conventional Commits (`feat:`, `fix:`, `test:`, `docs:`, `chore:`).

## Branches

| # | Branch | Scope | Needs |
|---|---|---|---|
| 1 | `fix/grimmory-3.6-endpoints` | Every tool checked against Grimmory v3.6.0 and repaired: routes, parameters and response shapes, sign-in by username, numeric ID validation, empty and HTML answers, event streams, timeouts and cancellation, tool annotations, an opt-in gate for 21 write tools (the 14 repaired ones and 7 that delete or replace data), refusals while Grimmory's auto-move setting is on and for comics that "Write Metadata to CBX" would convert, lock checks, no repeated sign-in after a refused password, tests against a fake Grimmory, README and skills | none |
| 2 | `feat/node-and-docker` | npm with a lockfile, Node 24 or later, type-checked tests, ESLint, a library entry separate from the command (`bin`), name and version checked against `package.json`, shutdown when stdin ends, on signals and on stdout errors, an end-to-end smoke test of the command and the image, a README and skills check, CI and release workflows and Dependabot, a Docker image (non-root, tini, amd64 and arm64); upstream's publish workflow and `.npmignore` removed | 1 |
| 3 | `test/integration-stack` | A throwaway Grimmory in Docker with generated public-domain books and role users, recorded fixtures, and integration tests run in CI | 1, 2 |
| 4 | `feat/sign-in` | Sign-in options beyond a password in the environment, a stored session with refresh, `login` and `logout` commands, an auth status tool, no exit when sign-in fails at start | 1, 2 |
| 5 | `feat/permission-based-tools` | Tools offered by the account's Grimmory permissions, enable and disable lists, visibility checks, dry runs with confirmation, progress, structured output, batch limits; replaces the opt-in gate of branch 1 | 4 |
| 6 | `feat/overwrite-guard` | A check that predicts where Grimmory will move a file and refuses moves onto existing files, with tools to preview moves and find path collisions; replaces the auto-move refusal of branch 1 | 1, 3, 5 |
| 7 | `feat/read-tools` | More read tools: search with facets, series, magic shelves, metadata providers and others | 1, 5 |
| 8 | `feat/metadata-tools` | Applying provider metadata, covers and metadata fetch jobs | 5, 6 |
| 9 | `feat/organize-tools` | Moving and organizing files, behind the overwrite guard | 6, 8 |
| 10 | `chore/sdk-update` | MCP SDK update, checked against the tool list snapshot, before the first release | 2 |
| 11 | `feat/http-transport` | Optional Streamable HTTP transport | 2, 4 |
| 12 | `docs/skills-and-evals` | Skill packaging and evaluations against the test data of branch 3 | 1, 3 |

## Testing

Tests never touch a real library: write tools rename and move files. Unit tests use a fake Grimmory behind a stubbed `fetch`. The smoke test runs the built server, or the Docker image, against a fake Grimmory on 127.0.0.1. Live checks use a throwaway Grimmory with generated public-domain books, removed after each run.
