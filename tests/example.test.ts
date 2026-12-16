/**
 * Example test demonstrating how to use the MCP test helpers.
 *
 * This file validates that the test infrastructure (setup, helpers,
 * factories) all wire together correctly.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  createTestMCPContext,
  callTool,
  listTools,
  cleanupMCPContext,
  type TestMCPContext,
} from "./helpers/mcp-helpers.js";
import { createBook, createBrowsePage } from "./helpers/factories.js";

describe("MCP Test Helpers", () => {
  let ctx: TestMCPContext;

  beforeAll(async () => {
    ctx = await createTestMCPContext();
  });

  afterAll(async () => {
    await cleanupMCPContext(ctx);
  });

  it("should connect client and server via InMemoryTransport", () => {
    expect(ctx.client).toBeDefined();
    expect(ctx.mcpServer).toBeDefined();
    expect(ctx.mcpServer.isConnected()).toBe(true);
  });

  it("should list tools and call a registered tool", async () => {
    const toolCtx = await createTestMCPContext({
      setup: (server) => {
        server.registerTool("ping", { description: "Returns pong" }, () => ({
          content: [{ type: "text" as const, text: "pong" }],
        }));
      },
    });

    try {
      const tools = await listTools(toolCtx);
      expect(tools).toHaveLength(1);
      expect(tools[0]!.name).toBe("ping");

      const result = await callTool<string>(toolCtx, "ping");
      expect(result).toBe("pong");
    } finally {
      await cleanupMCPContext(toolCtx);
    }
  });
});

describe("Fixtures", () => {
  it("creates a book shaped like Grimmory's response", () => {
    const book = createBook();
    expect(book.id).toBe(1);
    expect(book.metadata?.title).toBe("Pride and Prejudice");
    expect(book.title).toBeUndefined();
    expect(book.primaryFile?.book).toBe(true);
  });

  it("creates a browse page", () => {
    const page = createBrowsePage([createBook(), createBook({ id: 2 })]);
    expect(page.content).toHaveLength(2);
    expect(page.page.totalElements).toBe(2);
    expect(page.page.totalPages).toBe(1);
  });
});
