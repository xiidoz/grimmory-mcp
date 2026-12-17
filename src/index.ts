#!/usr/bin/env node
/**
 * Grimmory MCP Server - Command-line entry
 *
 * Signs in to Grimmory and serves MCP over stdio. Everything this process logs goes to stderr: stdout carries the
 * protocol. Programs that embed the server import lib.ts instead.
 */

import { constants } from 'node:os';
import { PassThrough } from 'node:stream';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ENABLE_TOOLS_ENV, TESTED_GRIMMORY_VERSION } from './constants.js';
import { createGrimmoryServer } from './server.js';
import { ConfigurationError, GrimmoryClient } from './services/grimmory-client.js';
import { parseEnabledTools, reportEnabledTools } from './tools/common.js';
import { logError, logInfo } from './utils.js';

/** How long shutdown waits for the MCP server to close. */
const SHUTDOWN_TIMEOUT_MS = 2_000;

let server: McpServer | undefined;
let stopping = false;

/**
 * Close the server and exit 0, within SHUTDOWN_TIMEOUT_MS. Closing aborts the signals of the requests still running,
 * and with them their requests to Grimmory; their answers are dropped. Answers already written are sent first: on
 * Linux and macOS, Node writes to a pipe asynchronously, and exiting would cut them off.
 */
function shutdown(reason: string): void {
  if (stopping) return;
  stopping = true;
  logInfo(`Shutting down: ${reason}`);
  const closed = server?.close().catch((error: unknown) => {
    logError(`Closing the server failed: ${error instanceof Error ? error.message : String(error)}`);
  });
  const flushed = Promise.resolve(closed).then(() =>
    process.stdout.writableLength > 0
      ? new Promise<void>((resolve) => process.stdout.write('', () => resolve()))
      : undefined,
  );
  const timeLimit = new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS));
  void Promise.race([flushed, timeLimit]).then(() => process.exit(0));
}

/** The first SIGTERM or SIGINT shuts down; a second one exits at once, with the code the signal alone would give. */
function onSignal(signal: 'SIGTERM' | 'SIGINT'): void {
  if (stopping) process.exit(128 + constants.signals[signal]);
  shutdown(`received ${signal}`);
}

/**
 * Read stdin from the start, so that its end is noticed even during sign-in: the SDK's stdio transport listens only
 * for data, never for the end. The transport reads the returned stream, which keeps what the client sends meanwhile.
 */
function watchStdin(): PassThrough {
  const input = new PassThrough();
  process.stdin.on('end', () => shutdown('stdin closed'));
  process.stdin.on('close', () => shutdown('stdin closed'));
  process.stdin.on('error', (error) => shutdown(`stdin failed: ${error.message}`));
  process.stdin.pipe(input);
  return input;
}

async function main() {
  // Before the sign-in, so that a client that leaves during it ends the process too.
  process.on('SIGTERM', () => onSignal('SIGTERM'));
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.stdout.on('error', (error: Error) => shutdown(`stdout failed: ${error.message}`));
  // Logging is best effort: a client that closed stderr must not turn a log line into a crash.
  process.stderr.on('error', () => undefined);
  const input = watchStdin();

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
  if (stopping) return;
  if (!authResult.success) {
    logError(authResult.error);
    process.exit(1);
  }

  const created = createGrimmoryServer(client, { enabledTools: enabled });
  const { tools } = created;
  const active = tools.registered.length - tools.disabled.length;
  logInfo(
    `${active} tools registered` +
      (tools.disabled.length ? `; ${tools.disabled.length} opt-in tools stay off (see ${ENABLE_TOOLS_ENV})` : '') +
      `. Tested with Grimmory v${TESTED_GRIMMORY_VERSION}.`,
  );

  server = created.server;
  await server.connect(new StdioServerTransport(input, process.stdout));

  logInfo('Server connected and ready');
}

main().catch((error) => {
  logError(`Fatal error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
