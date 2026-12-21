// ============================================================================
// The check that every test makes of every answer: one text block, and the structured content beside it
// ============================================================================

import { isDeepStrictEqual } from "node:util";

/** A tool's answer as the client gets it. */
export interface Answer {
  content?: unknown;
  structuredContent?: unknown;
  isError?: boolean;
}

/**
 * Throws when an answer breaks the rules of its structured content: every answer has one text block and an object as
 * structured content, which with `response_format: json` (the default) is the text's JSON. Only an error without a
 * report has no structured content. The SDK checks the structured content against the tool's output schema and
 * answers a mismatch with an error, which fails here too.
 */
export function checkAnswer(tool: string, args: Record<string, unknown>, answer: Answer): void {
  const blocks = Array.isArray(answer.content) ? (answer.content as Array<{ type?: string; text?: string }>) : [];
  const fail = (problem: string) => {
    throw new Error(`${tool} ${problem}: ${JSON.stringify(answer).slice(0, 400)}`);
  };
  if (blocks.length !== 1 || blocks[0]?.type !== "text") fail("answered with other than one text block");
  const text = blocks[0]?.text ?? "";
  const structured = answer.structuredContent;
  if (text.startsWith("Output validation error")) fail("answered with structured content that does not match its output schema");
  if (structured === undefined) {
    if (answer.isError === true) return;
    fail("answered without structured content");
  }
  if (typeof structured !== "object" || structured === null || Array.isArray(structured)) {
    fail("answered with structured content that is not an object");
  }
  if ((args.response_format ?? "json") !== "json") return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail("answered with text that is not JSON, though JSON was asked for");
  }
  if (!isDeepStrictEqual(parsed, structured)) fail("answered with JSON text that differs from its structured content");
}
