# Roadmap

This fork works on Grimmory MCP in small pull requests: one feature or fix each, squashed into `main` (see [CONTRIBUTING.md](CONTRIBUTING.md)). Fixes that upstream could take are kept small, so they can be offered back.

## Done

| # | Topic | Pull requests |
|---|---|---|
| 1 | Every tool checked against Grimmory v3.6.0 and repaired: routes, parameters and response shapes, sign-in by username, numeric ID validation, empty and HTML answers, event streams, timeouts and cancellation, tool annotations, an opt-in gate for 21 write tools (the 14 repaired ones and 7 that delete or replace data), refusals while Grimmory's auto-move setting is on and for comics that "Write Metadata to CBX" would convert, lock checks, no repeated sign-in after a refused password, tests against a fake Grimmory, README and skills | [#2](https://github.com/xiidoz/grimmory-mcp/pull/2), [#6](https://github.com/xiidoz/grimmory-mcp/pull/6), [#7](https://github.com/xiidoz/grimmory-mcp/pull/7), [#8](https://github.com/xiidoz/grimmory-mcp/pull/8), [#9](https://github.com/xiidoz/grimmory-mcp/pull/9), [#10](https://github.com/xiidoz/grimmory-mcp/pull/10), [#11](https://github.com/xiidoz/grimmory-mcp/pull/11) |
| 2 | npm with a lockfile, Node.js 24 or later, CI on Linux and Windows, checked commit messages, type-checked tests, ESLint, a library entry separate from the `grimmory-mcp` command, shutdown when stdin ends, on signals and on stdout errors, a Docker image (non-root, tini, amd64 and arm64), an end-to-end smoke test of the command and the image, a README and skills check, Dependabot, releases with release-please, the published image in the README, package links pointing at this repository | [#1](https://github.com/xiidoz/grimmory-mcp/pull/1), [#3](https://github.com/xiidoz/grimmory-mcp/pull/3), [#4](https://github.com/xiidoz/grimmory-mcp/pull/4), [#5](https://github.com/xiidoz/grimmory-mcp/pull/5), [#12](https://github.com/xiidoz/grimmory-mcp/pull/12), [#13](https://github.com/xiidoz/grimmory-mcp/pull/13), [#14](https://github.com/xiidoz/grimmory-mcp/pull/14), [#15](https://github.com/xiidoz/grimmory-mcp/pull/15), [#16](https://github.com/xiidoz/grimmory-mcp/pull/16), [#17](https://github.com/xiidoz/grimmory-mcp/pull/17), [#18](https://github.com/xiidoz/grimmory-mcp/pull/18), [#19](https://github.com/xiidoz/grimmory-mcp/pull/19), [#20](https://github.com/xiidoz/grimmory-mcp/pull/20), [#21](https://github.com/xiidoz/grimmory-mcp/pull/21), [#22](https://github.com/xiidoz/grimmory-mcp/pull/22), [#24](https://github.com/xiidoz/grimmory-mcp/pull/24), [#27](https://github.com/xiidoz/grimmory-mcp/pull/27), [#29](https://github.com/xiidoz/grimmory-mcp/pull/29) |
| 10 | MCP SDK 2 packages and zod 4, after two interim updates of SDK 1 by Dependabot | [#25](https://github.com/xiidoz/grimmory-mcp/pull/25), [#28](https://github.com/xiidoz/grimmory-mcp/pull/28), [#30](https://github.com/xiidoz/grimmory-mcp/pull/30) |

## Planned

Each topic becomes one or more pull requests. "Needs" names the topics that come first.

| # | Topic | Scope | Needs |
|---|---|---|---|
| 3 | Integration stack | A throwaway Grimmory in Docker with generated public-domain books and role users, recorded fixtures, and integration tests run in CI | |
| 4 | Sign-in | Sign-in options beyond a password in the environment, a stored session with refresh, `login` and `logout` commands, an auth status tool, no exit when sign-in fails at start | |
| 5 | Permission-based tools | Tools offered by the account's Grimmory permissions, enable and disable lists, visibility checks, dry runs with confirmation, progress, structured output, batch limits; replaces the opt-in gate | 4 |
| 6 | Overwrite guard | A check that predicts where Grimmory will move a file and refuses moves onto existing files, with tools to preview moves and find path collisions; replaces the auto-move refusal | 3, 5 |
| 7 | Read tools | More read tools: search with facets, series, magic shelves, metadata providers and others | 5 |
| 8 | Metadata tools | Applying provider metadata, covers and metadata fetch jobs | 5, 6 |
| 9 | Organize tools | Moving and organizing files, behind the overwrite guard | 6, 8 |
| 11 | HTTP transport | Optional Streamable HTTP transport | 4 |
| 12 | Skills and evaluations | Skill packaging and evaluations against the test data of topic 3 | 3 |
| 13 | Protocol 2026-07-28 | Serve MCP protocol version 2026-07-28 over stdio next to the 2025 versions, with the SDK's `serveStdio` | |

## Testing

Tests never touch a real library: write tools rename and move files. Unit tests use a fake Grimmory behind a stubbed `fetch`. The smoke test runs the built server, or the Docker image, against a fake Grimmory on 127.0.0.1. Live checks use a throwaway Grimmory with generated public-domain books, removed after each run.
