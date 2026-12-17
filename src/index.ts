#!/usr/bin/env node
/**
 * Grimmory MCP Server - Command-line entry
 *
 * Signs in to Grimmory and serves MCP over stdio. Everything this process logs goes to stderr: stdout carries the
 * protocol. Programs that embed the server import lib.ts instead.
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ENABLE_TOOLS_ENV, TESTED_GRIMMORY_VERSION } from './constants.js';
import { createGrimmoryServer } from './server.js';
import { ConfigurationError, GrimmoryClient } from './services/grimmory-client.js';
import { parseEnabledTools, reportEnabledTools } from './tools/common.js';
import { logError, logInfo } from './utils.js';

async function main() {
  let client: GrimmoryClient;
  try {
    client = new GrimmoryClient();
  } catch (error) {
    if (error instanceof ConfigurationError) {
      logError(error.message);
      process.exit(1);
    }
    throw error;
  }

  const { enabled, ignored } = parseEnabledTools(process.env[ENABLE_TOOLS_ENV]);
  reportEnabledTools(enabled, ignored);

  const authResult = await client.authenticate();
  if (!authResult.success) {
    logError(authResult.error);
    process.exit(1);
  }

  const { server, tools } = createGrimmoryServer(client, { enabledTools: enabled });
  const active = tools.registered.length - tools.disabled.length;
  logInfo(
    `${active} tools registered` +
      (tools.disabled.length ? `; ${tools.disabled.length} opt-in tools stay off (see ${ENABLE_TOOLS_ENV})` : '') +
      `. Tested with Grimmory v${TESTED_GRIMMORY_VERSION}.`,
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);

  logInfo('Server connected and ready');
}

main().catch((error) => {
  logError(`Fatal error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
