// ============================================================================
// Comparing Grimmory's answers with the recordings: what a newer Grimmory adds
// ============================================================================

import { describe, expect, it } from "vitest";
import { recordedAnswer, withoutNewFields } from "./helpers/recorded.js";

describe("withoutNewFields", () => {
  it("leaves out and names a field that Grimmory added, at any depth", () => {
    const recorded = recordedAnswer<{ userSettings: Record<string, unknown> }>("user-admin");
    const answer = { ...recorded, userSettings: { sidebarLayout: null, ...recorded.userSettings }, badge: "gold" };

    expect(withoutNewFields(answer, recorded)).toEqual({ answer: recorded, fields: ["userSettings.sidebarLayout", "badge"] });
  });

  it("names a field of a list's items once", () => {
    const recorded = { content: [{ id: 1 }, { id: 2 }] };
    const answer = { content: [{ id: 1, pinned: true }, { id: 2, pinned: false }] };

    expect(withoutNewFields(answer, recorded)).toEqual({ answer: recorded, fields: ["content[].pinned"] });
  });

  it("keeps every other difference, so that the comparison still fails", () => {
    const recorded = { id: 1, name: "Reading", theme: "light", books: [{ id: 1 }], cover: null, tags: ["a"] };
    const answer = { id: 1, theme: "dark", books: [{ id: 1 }, { id: 2, title: "New" }], cover: { url: "x" }, tags: "a" };

    expect(withoutNewFields(answer, recorded)).toEqual({ answer, fields: [] });
  });

  it("keeps the order of the fields, which the recordings are compared by", () => {
    const { answer } = withoutNewFields({ a: 1, added: 2, b: 3 }, { b: 3, a: 1 });

    expect(JSON.stringify(answer)).toBe('{"a":1,"b":3}');
  });
});
