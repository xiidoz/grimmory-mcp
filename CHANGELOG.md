# Changelog

## [1.1.1](https://github.com/xiidoz/grimmory-mcp/compare/v1.1.0...v1.1.1) (2026-12-30)


### Bug Fixes

* say in 14 tool descriptions when to use the tool, and mark list_reviews as writing ([#13](https://github.com/xiidoz/grimmory-mcp/issues/13)) ([39c391b](https://github.com/xiidoz/grimmory-mcp/commit/39c391b3d746813efc3b65d322f80458fd140969))

## [1.1.0](https://github.com/xiidoz/grimmory-mcp/compare/v1.0.1...v1.1.0) (2026-12-30)


### Features

* list the server in the official MCP Registry ([#11](https://github.com/xiidoz/grimmory-mcp/issues/11)) ([f385fbe](https://github.com/xiidoz/grimmory-mcp/commit/f385fbe6ca124b5b4848da08b933e4252d3a0275))

## [1.0.1](https://github.com/xiidoz/grimmory-mcp/compare/v1.0.0...v1.0.1) (2026-12-28)


### Bug Fixes

* suggest --port when the system has reserved the port of login --sso ([#105](https://github.com/xiidoz/grimmory-mcp-archive/issues/105)) ([ac0ff96](https://github.com/xiidoz/grimmory-mcp/commit/ac0ff96726b51eeee7f2cd33a2c67b617fe978ec))

## 1.0.0 (2026-12-25)


### ⚠ BREAKING CHANGES

* GRIMMORY_MCP_ENABLE_TOOLS has no effect any more; the server says so at start. To keep tools from the assistant, set GRIMMORY_MCP_READ_ONLY=true or name them in GRIMMORY_MCP_DISABLE_TOOLS. The library no longer exports OPT_IN_TOOLS, parseEnabledTools and ENABLE_TOOLS_ENV, and createGrimmoryServer takes readOnly and disabled instead of enabledTools.
* **deps:** the library entry builds on @modelcontextprotocol/server 2.x and zod 4: createGrimmoryServer returns that package's McpServer, and code that registers tools on it needs zod 4 schemas. Calling a disabled tool is a protocol error rather than a tool result with isError.
* these seven tools are no longer listed unless enabled.
* Node.js 24 or later is required, and the server is installed with npm from package-lock.json; bun.lock is gone.
* set GRIMMORY_USERNAME to the Grimmory username. The 14 repaired write tools must be enabled with GRIMMORY_MCP_ENABLE_TOOLS. get_provider_metadata is removed. Several tools lost inputs Grimmory never read, such as paging on list_libraries. Node.js 20.19 or later is required.

### Features

* add a Docker image ([#16](https://github.com/xiidoz/grimmory-mcp-archive/issues/16)) ([3462ee2](https://github.com/xiidoz/grimmory-mcp/commit/3462ee2a7a834fb1856f4c54209a6b10204cd3db))
* add a library entry and a grimmory-mcp command ([#14](https://github.com/xiidoz/grimmory-mcp-archive/issues/14)) ([d88ae6c](https://github.com/xiidoz/grimmory-mcp/commit/d88ae6c83382f537fd50f61394f2c474abfcbd80))
* add grimmory_get_reading_activity ([#92](https://github.com/xiidoz/grimmory-mcp-archive/issues/92)) ([4c4b2d1](https://github.com/xiidoz/grimmory-mcp/commit/4c4b2d1738eb9f66e6b62f467138b525a276f76a))
* add grimmory_list_series ([#93](https://github.com/xiidoz/grimmory-mcp-archive/issues/93)) ([2f294a9](https://github.com/xiidoz/grimmory-mcp/commit/2f294a94c171961540b8a3b6072c76c2296c422d))
* add library statistics and more reading statistics ([#90](https://github.com/xiidoz/grimmory-mcp-archive/issues/90)) ([c0cb49e](https://github.com/xiidoz/grimmory-mcp/commit/c0cb49e3a00af400fa5c80e8847918a9d60ee1ce))
* answer every tool call with structured content ([#81](https://github.com/xiidoz/grimmory-mcp-archive/issues/81)) ([15ba8c7](https://github.com/xiidoz/grimmory-mcp/commit/15ba8c7cfb0d2cf0d8ec703c755e43c2d5f8a3d9))
* apply a provider's result with its cover, or only to empty fields ([#76](https://github.com/xiidoz/grimmory-mcp-archive/issues/76)) ([70de4bb](https://github.com/xiidoz/grimmory-mcp/commit/70de4bbbf79c0f906ab61c6b40e4f1c7bf3c75ef))
* declare output schemas for the author, review, cover and sign-in tools ([#83](https://github.com/xiidoz/grimmory-mcp-archive/issues/83)) ([bc5fb72](https://github.com/xiidoz/grimmory-mcp/commit/bc5fb725499520f7dc20e9b658d23cd2fd9fabf0))
* declare output schemas for the book, library, shelf, stats, note and reading tools ([#82](https://github.com/xiidoz/grimmory-mcp-archive/issues/82)) ([347ebd6](https://github.com/xiidoz/grimmory-mcp/commit/347ebd6937d237bba12b7b3f22524bd31284907f))
* declare output schemas for the fetch job and file tools ([#85](https://github.com/xiidoz/grimmory-mcp-archive/issues/85)) ([3ef3a16](https://github.com/xiidoz/grimmory-mcp/commit/3ef3a16d9ac7401e7cc67a5cb4c8917a9aeafece))
* declare output schemas for the metadata and sidecar tools ([#84](https://github.com/xiidoz/grimmory-mcp-archive/issues/84)) ([4f4abb3](https://github.com/xiidoz/grimmory-mcp/commit/4f4abb30fdd00bef626cdae22197bf78a4a484c2))
* fetch metadata for many books, and review the results ([#77](https://github.com/xiidoz/grimmory-mcp-archive/issues/77)) ([36ad29d](https://github.com/xiidoz/grimmory-mcp/commit/36ad29d22d764f40156db78ea1c6b5f442b36f49))
* find books whose files share a path, or would ([#65](https://github.com/xiidoz/grimmory-mcp-archive/issues/65)) ([5b9c899](https://github.com/xiidoz/grimmory-mcp/commit/5b9c89903275de914346264ab8734718d3bf65b4))
* hide the tools that delete or replace data until they are enabled ([#10](https://github.com/xiidoz/grimmory-mcp-archive/issues/10)) ([f509515](https://github.com/xiidoz/grimmory-mcp/commit/f509515ae37f2918bee415acf3d0f5a27a9304e3))
* let metadata writes go ahead while Grimmory moves files ([#46](https://github.com/xiidoz/grimmory-mcp-archive/issues/46)) ([1f3f3d3](https://github.com/xiidoz/grimmory-mcp/commit/1f3f3d3187c42793afea57c276ef653e76a33aa8)), refs [#43](https://github.com/xiidoz/grimmory-mcp-archive/issues/43)
* list a series in number order, and the magic shelves ([#68](https://github.com/xiidoz/grimmory-mcp-archive/issues/68)) ([f14fdc0](https://github.com/xiidoz/grimmory-mcp/commit/f14fdc04097b97f463d56074ea8d92791b2bb100))
* move books' files to their naming pattern, or into another library ([#79](https://github.com/xiidoz/grimmory-mcp-archive/issues/79)) ([04f24e8](https://github.com/xiidoz/grimmory-mcp/commit/04f24e84e0acda9c1381fcd5a1b7bdc46fc81aa2)), refs [#40](https://github.com/xiidoz/grimmory-mcp-archive/issues/40)
* offer only the tools the account's permissions allow ([#59](https://github.com/xiidoz/grimmory-mcp-archive/issues/59)) ([92faf5e](https://github.com/xiidoz/grimmory-mcp/commit/92faf5e1cdc9d10f79ff6d9024a1d0cf5ef8bb7b))
* organize a whole library's files with grimmory_move_files ([#80](https://github.com/xiidoz/grimmory-mcp-archive/issues/80)) ([9080089](https://github.com/xiidoz/grimmory-mcp/commit/908008908e4db1cc7b97c3ae058b358ff81e7152)), refs [#40](https://github.com/xiidoz/grimmory-mcp-archive/issues/40)
* preview large writes and make them with a confirm token ([#61](https://github.com/xiidoz/grimmory-mcp-archive/issues/61)) ([5080c3a](https://github.com/xiidoz/grimmory-mcp/commit/5080c3a1205651eb143b159ac0ea1979977f1e0a))
* preview where Grimmory will move a book's files ([#63](https://github.com/xiidoz/grimmory-mcp-archive/issues/63)) ([ee75a14](https://github.com/xiidoz/grimmory-mcp/commit/ee75a1472e05d44b7729542ba4a5952bfa559f05))
* read books by ID, library health, providers and duplicates ([#71](https://github.com/xiidoz/grimmory-mcp-archive/issues/71)) ([5d77b54](https://github.com/xiidoz/grimmory-mcp/commit/5d77b54a9a528aad90163785839c71473131418c))
* read the book before writes that name one ([#60](https://github.com/xiidoz/grimmory-mcp-archive/issues/60)) ([7c14cd9](https://github.com/xiidoz/grimmory-mcp/commit/7c14cd9c829373cd9472cb75e9c6fb9267d17f58))
* refuse writes that would move a file onto another book's ([#64](https://github.com/xiidoz/grimmory-mcp-archive/issues/64)) ([273bfa5](https://github.com/xiidoz/grimmory-mcp/commit/273bfa5bdb87c4c53f0d03f67a2cb5a0c41c0526))
* report progress from long tools when the client asks ([#62](https://github.com/xiidoz/grimmory-mcp-archive/issues/62)) ([4a5e37b](https://github.com/xiidoz/grimmory-mcp/commit/4a5e37ba69072056b627b65684a598b584fba182))
* run the server with npx, from the npm package grimmory-mcp ([#101](https://github.com/xiidoz/grimmory-mcp-archive/issues/101)) ([183aad7](https://github.com/xiidoz/grimmory-mcp/commit/183aad7661fc79140fe61219abc71679a72b2861))
* search books by facets and list the facets' values ([#67](https://github.com/xiidoz/grimmory-mcp-archive/issues/67)) ([93ba4f3](https://github.com/xiidoz/grimmory-mcp/commit/93ba4f340f1da87a26ecd67dcfacd361971bf786))
* serve MCP over HTTP with a token ([#86](https://github.com/xiidoz/grimmory-mcp-archive/issues/86)) ([f009cdc](https://github.com/xiidoz/grimmory-mcp/commit/f009cdc3be41d14c07beac5c0d1b3880033921d4))
* serve MCP protocol version 2026-07-28 ([#57](https://github.com/xiidoz/grimmory-mcp-archive/issues/57)) ([a7851f4](https://github.com/xiidoz/grimmory-mcp/commit/a7851f44c50292ed0a6fc33effe79a5e43af234c))
* serve the five skills to MCP clients ([#94](https://github.com/xiidoz/grimmory-mcp-archive/issues/94)) ([452528b](https://github.com/xiidoz/grimmory-mcp/commit/452528b36aff5ea3202cb4626338d6f474ee3844))
* set a book's cover, and regenerate the covers of many books ([#75](https://github.com/xiidoz/grimmory-mcp-archive/issues/75)) ([1f582b4](https://github.com/xiidoz/grimmory-mcp/commit/1f582b43531d0f686c9f6045ebe6fb9198844941))
* sign clients in with Grimmory's single sign-on on the server's page ([#88](https://github.com/xiidoz/grimmory-mcp-archive/issues/88)) ([24db3ca](https://github.com/xiidoz/grimmory-mcp/commit/24db3ca20a9665f5fde24bd649249db21415292d))
* sign clients in with OAuth, with passwords on the server's page ([#87](https://github.com/xiidoz/grimmory-mcp-archive/issues/87)) ([b1aed4f](https://github.com/xiidoz/grimmory-mcp/commit/b1aed4f805cd5566062e4916dd581b390e615d20))
* sign in once with login, and keep the session ([#55](https://github.com/xiidoz/grimmory-mcp-archive/issues/55)) ([b8af412](https://github.com/xiidoz/grimmory-mcp/commit/b8af41239227204690fd51c7607bf9eeb3ba3ff4))
* sign in through single sign-on with login --sso ([#56](https://github.com/xiidoz/grimmory-mcp-archive/issues/56)) ([56c0df0](https://github.com/xiidoz/grimmory-mcp/commit/56c0df0edd95749e6fa2a5ed2c377685e772c8cc))
* split a value into several with consolidate_metadata ([#47](https://github.com/xiidoz/grimmory-mcp-archive/issues/47)) ([4f0f8a6](https://github.com/xiidoz/grimmory-mcp/commit/4f0f8a618901937dd13c4144d2b605adad7c0c76)), refs [#44](https://github.com/xiidoz/grimmory-mcp-archive/issues/44)
* start without a working sign-in, and sign in by a proxy ([#54](https://github.com/xiidoz/grimmory-mcp-archive/issues/54)) ([2c82ae3](https://github.com/xiidoz/grimmory-mcp/commit/2c82ae3057b35563f00aac0545df44f6c52c07c3))
* support Grimmory v3.7.0 ([#78](https://github.com/xiidoz/grimmory-mcp-archive/issues/78)) ([12bee54](https://github.com/xiidoz/grimmory-mcp/commit/12bee54f7133fa5588abb9effc58283861ade615))
* turn every tool on by default ([#32](https://github.com/xiidoz/grimmory-mcp-archive/issues/32)) ([732e497](https://github.com/xiidoz/grimmory-mcp/commit/732e4973329f1c16d686a503a5c36b29f17294d0))


### Bug Fixes

* check and describe what Grimmory does in reading, author and review tools ([#7](https://github.com/xiidoz/grimmory-mcp-archive/issues/7)) ([65a49bc](https://github.com/xiidoz/grimmory-mcp/commit/65a49bce43d99db76ce6d0bb73c06a039255edf2))
* check only the comics a merge, deletion or sidecar import changes ([#72](https://github.com/xiidoz/grimmory-mcp-archive/issues/72)) ([706cdcb](https://github.com/xiidoz/grimmory-mcp/commit/706cdcb0baf3c42fef4d568978c2a01ad7c0d409))
* confirm author photos and sidecar exports against what Grimmory wrote ([#6](https://github.com/xiidoz/grimmory-mcp-archive/issues/6)) ([f5d3721](https://github.com/xiidoz/grimmory-mcp/commit/f5d37214e1d2d1e3c471085210f7ca24f7edb95e))
* **deps:** bump @hono/node-server from 1.19.20 to 2.1.13 ([#28](https://github.com/xiidoz/grimmory-mcp-archive/issues/28)) ([d26ed3a](https://github.com/xiidoz/grimmory-mcp/commit/d26ed3a78d7905d215378341836525e154b2a89e))
* **deps:** bump @modelcontextprotocol/sdk from 1.29.0 to 1.32.0 ([#25](https://github.com/xiidoz/grimmory-mcp-archive/issues/25)) ([54e7afe](https://github.com/xiidoz/grimmory-mcp/commit/54e7afedd3e76c4f7ebac3476af2193e33b006db))
* **deps:** move to the MCP SDK 2 packages and zod 4 ([#30](https://github.com/xiidoz/grimmory-mcp-archive/issues/30)) ([fd07f82](https://github.com/xiidoz/grimmory-mcp/commit/fd07f82c25cd213add18ae5da4d86bf0bffb87bb))
* have the skills wait for a yes to a preview, and shorten them ([#96](https://github.com/xiidoz/grimmory-mcp-archive/issues/96)) ([bb289a7](https://github.com/xiidoz/grimmory-mcp/commit/bb289a78c7670dbff5afeffade53d0e05f565529))
* refuse metadata writes that would convert .cbr and .cb7 comics ([#8](https://github.com/xiidoz/grimmory-mcp-archive/issues/8)) ([8d5f48f](https://github.com/xiidoz/grimmory-mcp/commit/8d5f48fa3e4ddc4e901716cab623ea3f9b9ea472))
* repair the tools for Grimmory v3.6.0 ([#2](https://github.com/xiidoz/grimmory-mcp-archive/issues/2)) ([4584800](https://github.com/xiidoz/grimmory-mcp/commit/4584800a3be3459de990089a93a9128954910261))
* say when an ISBN lookup asked no provider, since all are off ([#97](https://github.com/xiidoz/grimmory-mcp-archive/issues/97)) ([8eb046f](https://github.com/xiidoz/grimmory-mcp/commit/8eb046f9da27a03900886a20e86c4b5599d54d22))
* shut down when the client leaves, or on SIGTERM and SIGINT ([#15](https://github.com/xiidoz/grimmory-mcp-archive/issues/15)) ([3de638e](https://github.com/xiidoz/grimmory-mcp/commit/3de638eda82ab7a35ce1f58e6a8f018bccd6216d))
* stop retrying a refused sign-in, and report broken answers truthfully ([#9](https://github.com/xiidoz/grimmory-mcp-archive/issues/9)) ([9c6ee75](https://github.com/xiidoz/grimmory-mcp/commit/9c6ee75be755d0ded516348b2f6760b7bd4022ad))


### Build System

* switch to npm, require Node.js 24 and state GPL-3.0-only ([#3](https://github.com/xiidoz/grimmory-mcp-archive/issues/3)) ([d27beb3](https://github.com/xiidoz/grimmory-mcp/commit/d27beb3c313296e251edfb16401bcc52630bc5d7))
