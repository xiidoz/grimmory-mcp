// ============================================================================
// The token of a preview, which a large write answers its first call with (see src/confirmation.ts)
// ============================================================================

/** The token of a preview in JSON, or undefined when the answer is not a preview. */
export function confirmToken(result: { isError: boolean; text: string }): string | undefined {
  if (result.isError) return undefined;
  try {
    const token = (JSON.parse(result.text) as { confirm?: unknown }).confirm;
    return typeof token === "string" ? token : undefined;
  } catch {
    return undefined;
  }
}
