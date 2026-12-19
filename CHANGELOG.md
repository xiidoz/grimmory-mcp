# Changelog

## 0.1.0 (2026-12-19)


### ⚠ BREAKING CHANGES

* GRIMMORY_MCP_ENABLE_TOOLS has no effect any more; the server says so at start. To keep tools from the assistant, set GRIMMORY_MCP_READ_ONLY=true or name them in GRIMMORY_MCP_DISABLE_TOOLS. The library no longer exports OPT_IN_TOOLS, parseEnabledTools and ENABLE_TOOLS_ENV, and createGrimmoryServer takes readOnly and disabled instead of enabledTools.
* **deps:** the library entry builds on @modelcontextprotocol/server 2.x and zod 4: createGrimmoryServer returns that package's McpServer, and code that registers tools on it needs zod 4 schemas. Calling a disabled tool is a protocol error rather than a tool result with isError.
* these seven tools are no longer listed unless enabled.
* Node.js 24 or later is required, and the server is installed with npm from package-lock.json; bun.lock is gone.
* set GRIMMORY_USERNAME to the Grimmory username. The 14 repaired write tools must be enabled with GRIMMORY_MCP_ENABLE_TOOLS. get_provider_metadata is removed. Several tools lost inputs Grimmory never read, such as paging on list_libraries. Node.js 20.19 or later is required.

### Features

* add a Docker image ([#16](https://github.com/xiidoz/grimmory-mcp/issues/16)) ([3462ee2](https://github.com/xiidoz/grimmory-mcp/commit/3462ee2a7a834fb1856f4c54209a6b10204cd3db))
* add a library entry and a grimmory-mcp command ([#14](https://github.com/xiidoz/grimmory-mcp/issues/14)) ([d88ae6c](https://github.com/xiidoz/grimmory-mcp/commit/d88ae6c83382f537fd50f61394f2c474abfcbd80))
* hide the tools that delete or replace data until they are enabled ([#10](https://github.com/xiidoz/grimmory-mcp/issues/10)) ([f509515](https://github.com/xiidoz/grimmory-mcp/commit/f509515ae37f2918bee415acf3d0f5a27a9304e3))
* let metadata writes go ahead while Grimmory moves files ([#46](https://github.com/xiidoz/grimmory-mcp/issues/46)) ([1f3f3d3](https://github.com/xiidoz/grimmory-mcp/commit/1f3f3d3187c42793afea57c276ef653e76a33aa8)), refs [#43](https://github.com/xiidoz/grimmory-mcp/issues/43)
* sign in once with login, and keep the session ([#55](https://github.com/xiidoz/grimmory-mcp/issues/55)) ([b8af412](https://github.com/xiidoz/grimmory-mcp/commit/b8af41239227204690fd51c7607bf9eeb3ba3ff4))
* sign in through single sign-on with login --sso ([#56](https://github.com/xiidoz/grimmory-mcp/issues/56)) ([56c0df0](https://github.com/xiidoz/grimmory-mcp/commit/56c0df0edd95749e6fa2a5ed2c377685e772c8cc))
* split a value into several with consolidate_metadata ([#47](https://github.com/xiidoz/grimmory-mcp/issues/47)) ([4f0f8a6](https://github.com/xiidoz/grimmory-mcp/commit/4f0f8a618901937dd13c4144d2b605adad7c0c76)), refs [#44](https://github.com/xiidoz/grimmory-mcp/issues/44)
* start without a working sign-in, and sign in by a proxy ([#54](https://github.com/xiidoz/grimmory-mcp/issues/54)) ([2c82ae3](https://github.com/xiidoz/grimmory-mcp/commit/2c82ae3057b35563f00aac0545df44f6c52c07c3))
* turn every tool on by default ([#32](https://github.com/xiidoz/grimmory-mcp/issues/32)) ([732e497](https://github.com/xiidoz/grimmory-mcp/commit/732e4973329f1c16d686a503a5c36b29f17294d0))


### Bug Fixes

* check and describe what Grimmory does in reading, author and review tools ([#7](https://github.com/xiidoz/grimmory-mcp/issues/7)) ([65a49bc](https://github.com/xiidoz/grimmory-mcp/commit/65a49bce43d99db76ce6d0bb73c06a039255edf2))
* confirm author photos and sidecar exports against what Grimmory wrote ([#6](https://github.com/xiidoz/grimmory-mcp/issues/6)) ([f5d3721](https://github.com/xiidoz/grimmory-mcp/commit/f5d37214e1d2d1e3c471085210f7ca24f7edb95e))
* **deps:** bump @hono/node-server from 1.19.20 to 2.1.13 ([#28](https://github.com/xiidoz/grimmory-mcp/issues/28)) ([d26ed3a](https://github.com/xiidoz/grimmory-mcp/commit/d26ed3a78d7905d215378341836525e154b2a89e))
* **deps:** bump @modelcontextprotocol/sdk from 1.29.0 to 1.32.0 ([#25](https://github.com/xiidoz/grimmory-mcp/issues/25)) ([54e7afe](https://github.com/xiidoz/grimmory-mcp/commit/54e7afedd3e76c4f7ebac3476af2193e33b006db))
* **deps:** move to the MCP SDK 2 packages and zod 4 ([#30](https://github.com/xiidoz/grimmory-mcp/issues/30)) ([fd07f82](https://github.com/xiidoz/grimmory-mcp/commit/fd07f82c25cd213add18ae5da4d86bf0bffb87bb))
* refuse metadata writes that would convert .cbr and .cb7 comics ([#8](https://github.com/xiidoz/grimmory-mcp/issues/8)) ([8d5f48f](https://github.com/xiidoz/grimmory-mcp/commit/8d5f48fa3e4ddc4e901716cab623ea3f9b9ea472))
* repair the tools for Grimmory v3.6.0 ([#2](https://github.com/xiidoz/grimmory-mcp/issues/2)) ([4584800](https://github.com/xiidoz/grimmory-mcp/commit/4584800a3be3459de990089a93a9128954910261))
* shut down when the client leaves, or on SIGTERM and SIGINT ([#15](https://github.com/xiidoz/grimmory-mcp/issues/15)) ([3de638e](https://github.com/xiidoz/grimmory-mcp/commit/3de638eda82ab7a35ce1f58e6a8f018bccd6216d))
* stop retrying a refused sign-in, and report broken answers truthfully ([#9](https://github.com/xiidoz/grimmory-mcp/issues/9)) ([9c6ee75](https://github.com/xiidoz/grimmory-mcp/commit/9c6ee75be755d0ded516348b2f6760b7bd4022ad))


### Build System

* switch to npm, require Node.js 24 and state GPL-3.0-only ([#3](https://github.com/xiidoz/grimmory-mcp/issues/3)) ([d27beb3](https://github.com/xiidoz/grimmory-mcp/commit/d27beb3c313296e251edfb16401bcc52630bc5d7))
