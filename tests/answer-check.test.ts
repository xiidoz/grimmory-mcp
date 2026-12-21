// ============================================================================
// The check that the test helpers make of every answer
// ============================================================================

import { describe, expect, it } from "vitest";
import { checkAnswer } from "./helpers/answer-check.js";

const answer = (text: string, structuredContent?: unknown, isError?: boolean) => ({
  content: [{ type: "text", text }],
  ...(structuredContent === undefined ? {} : { structuredContent }),
  ...(isError ? { isError } : {}),
});

describe("checkAnswer", () => {
  it("passes JSON text with the same structured content, Markdown with any, and an error without", () => {
    expect(() => checkAnswer("t", {}, answer('{"a":1}', { a: 1 }))).not.toThrow();
    expect(() => checkAnswer("t", { response_format: "markdown" }, answer("# A", { a: 1 }))).not.toThrow();
    expect(() => checkAnswer("t", {}, answer("Error: Nope", undefined, true))).not.toThrow();
  });

  it("fails an answer without structured content, with other than an object, or with JSON that differs", () => {
    expect(() => checkAnswer("t", {}, answer('{"a":1}'))).toThrow(/without structured content/);
    expect(() => checkAnswer("t", {}, answer("[1]", [1]))).toThrow(/not an object/);
    expect(() => checkAnswer("t", {}, answer('{"a":1}', { a: 2 }))).toThrow(/differs from its structured content/);
    expect(() => checkAnswer("t", {}, answer("Deleted.", { message: "Deleted." }))).toThrow(/not JSON/);
  });

  it("fails an answer with a second text block", () => {
    const twoBlocks = { content: [{ type: "text", text: '{"a":1}' }, { type: "text", text: "A note." }], structuredContent: { a: 1 } };
    expect(() => checkAnswer("t", {}, twoBlocks)).toThrow(/other than one text block/);
  });
});
