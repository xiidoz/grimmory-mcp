// ============================================================================
// grimmory_get_reading_activity (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, createHarness, type Harness } from "./helpers/fake-grimmory.js";

const TOOL = "grimmory_get_reading_activity";
const READING = "/api/v1/stats/reading";
const ALL_BOOKS = "For all books this account can see.";

/** No statistic has any data. */
const NOTHING = {
  slots: { rows: [], days: [0, 0, 0, 0, 0, 0, 0] },
  activity: { rows: [] },
  days: { rows: [], streaks: { current: 0, longest: 0, readingDays: 0 } },
  genres: { rows: [] },
  week: { rows: [], truncated: false },
  "days-to-finish": { rows: [], median: null, quickest: null, longest: null },
};

let h: Harness;

/** Grimmory's answers: those given, and no data for the other statistics. */
function answers(given: Partial<Record<keyof typeof NOTHING, object>> = {}) {
  for (const [name, answer] of Object.entries({ ...NOTHING, ...given })) h.fake.on("GET", `${READING}/${name}`, answer);
}

/** The statistics asked for with their parameters, such as "slots period=2026 tz=UTC", in alphabetical order. */
const asked = () =>
  h.fake.apiRequests
    .map(({ path, query }) => [path.slice(READING.length + 1), ...[...query].map(([key, value]) => `${key}=${value}`).sort()].join(" "))
    .sort();

const setNow = (now: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await h.close();
});

describe("the period", () => {
  it("asks for what Grimmory has for it", async () => {
    setNow("2026-12-23T12:00:00Z");
    answers();
    const requests: Record<string, string[]> = {
      all: ["activity tz=UTC", "days tz=UTC year=2026", "genres tz=UTC", "slots period=all tz=UTC"],
      "2025": ["activity tz=UTC", "days tz=UTC year=2025", "days-to-finish tz=UTC year=2025", "slots period=2025 tz=UTC"],
      "2025-10": ["activity tz=UTC", "days tz=UTC year=2025", "slots period=2025-10 tz=UTC"],
      "2025-W43": ["slots period=2025-W43 tz=UTC", "week tz=UTC week=2025-W43"],
    };

    for (const [period, expected] of Object.entries(requests)) {
      h.fake.requests.length = 0;
      const result = await h.call(TOOL, { period, timeZone: "UTC" });

      expect(result.json(), period).toMatchObject({ period, timeZone: "UTC", selection: ALL_BOOKS });
      expect(asked(), period).toEqual(expected);
    }
  });

  it("is the current year by default, in the time zone of the call", async () => {
    setNow("2026-12-31T23:30:00Z");
    answers();

    const utc = await h.call(TOOL, { timeZone: "UTC" });
    const berlin = await h.call(TOOL, { timeZone: "Europe/Berlin" });

    expect(utc.json()).toMatchObject({ period: "2026", timeZone: "UTC" });
    expect(berlin.json()).toMatchObject({ period: "2027", timeZone: "Europe/Berlin" });
  });

  it("can be a year given as a number", async () => {
    answers();

    expect((await h.call(TOOL, { period: 2025, timeZone: "UTC" })).json()).toMatchObject({ period: "2025" });
  });

  it("is refused before any request when it does not exist", async () => {
    // 2026 has 53 ISO weeks, 2025 has 52.
    for (const period of ["2026-13", "2026-00", "2025-W53", "2026-W00", "2026-W54", "2026-12-24", "this year", "26", ""]) {
      const result = await h.call(TOOL, { period });

      expect(result.isError, period).toBe(true);
      expect(result.text, period).toContain('period must be "all", a year such as "2026", a month such as "2026-12" or an ISO week such as "2026-W52"');
    }
    expect(h.fake.apiRequests).toEqual([]);
    answers();
    expect((await h.call(TOOL, { period: "2026-W53" })).isError).toBe(false);
  });
});

describe("the time zone", () => {
  it("is the server's own by default", async () => {
    vi.stubEnv("TZ", "America/New_York");
    setNow("2027-01-01T03:00:00Z");
    answers();

    const result = await h.call(TOOL, {});

    expect(result.json()).toMatchObject({ period: "2026", timeZone: "America/New_York" });
    expect(h.fake.apiRequests.map((request) => request.query.get("tz"))).toEqual(Array(4).fill("America/New_York"));
  });

  it("is UTC when the server's own has no name", async () => {
    // Node.js gives no name, or "Etc/Unknown", for a TZ it does not know.
    for (const timeZone of [undefined, "Etc/Unknown"]) {
      const options = new Intl.DateTimeFormat().resolvedOptions();
      const own = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ ...options, timeZone: timeZone as string });
      answers();
      const result = await h.call(TOOL, { period: "all" });
      own.mockRestore();

      expect(result.json()).toMatchObject({ timeZone: "UTC" });
    }
  });

  it("goes to Grimmory in its proper case, and under the name given", async () => {
    answers();

    for (const [given, sent] of [["europe/berlin", "Europe/Berlin"], ["Asia/Kolkata", "Asia/Kolkata"], ["utc", "UTC"], ["+02:00", "+02:00"]]) {
      h.fake.requests.length = 0;
      expect((await h.call(TOOL, { period: "all", timeZone: given })).json()).toMatchObject({ timeZone: sent });
      expect(h.fake.apiRequests[0]!.query.get("tz")).toBe(sent);
    }
  });

  it("is refused before any request when it is unknown", async () => {
    for (const timeZone of ["Mars/Base", ""]) {
      const result = await h.call(TOOL, { timeZone });

      expect(result.isError).toBe(true);
      expect(result.text).toContain('timeZone must be a time zone of the IANA database, such as "Europe/Berlin"');
    }
    expect(h.fake.apiRequests).toEqual([]);
  });
});

describe("the figures", () => {
  const slots = {
    rows: [
      { weekday: 1, hour: 22, seconds: 3600 },
      { weekday: 7, hour: 22, seconds: 1800 },
      { weekday: 7, hour: 9, seconds: 95 },
    ],
    days: [52, 52, 52, 52, 51, 51, 51],
  };
  const activity = {
    rows: [
      { month: "2025-11", added: 4, finished: 1, finishedPages: 200, backlogChange: 3 },
      { month: "2026-01", added: 1, finished: 2, finishedPages: 500, backlogChange: -1 },
      { month: "2026-10", added: 0, finished: 1, finishedPages: 0, backlogChange: -1 },
    ],
  };
  const days = {
    rows: [
      { day: "2026-01-31", sessions: 1 },
      { day: "2026-10-01", sessions: 3 },
      { day: "2026-10-02", sessions: 1 },
    ],
    streaks: { current: 0, longest: 6, readingDays: 40 },
  };
  const readingTime = {
    minutes: 92,
    weekdays: [
      { weekday: "Monday", minutes: 60, days: 52 },
      { weekday: "Tuesday", minutes: 0, days: 52 },
      { weekday: "Wednesday", minutes: 0, days: 52 },
      { weekday: "Thursday", minutes: 0, days: 52 },
      { weekday: "Friday", minutes: 0, days: 51 },
      { weekday: "Saturday", minutes: 0, days: 51 },
      { weekday: "Sunday", minutes: 32, days: 51 },
    ],
    hours: [
      { hour: 9, minutes: 2 },
      { hour: 22, minutes: 90 },
    ],
  };
  const SESSIONS_ONLY = expect.stringMatching(/^Reading time counts only recorded sessions.* in full for the day and hour in which it began/) as unknown;
  const FINISH_DATE = expect.stringContaining("A book counts as finished on its finish date") as unknown;

  it("of a year: per month, with the streaks and the days to finish", async () => {
    const titles = [{ title: "Emma", days: 3 }, { title: "Persuasion", days: 5 }];
    answers({
      slots,
      activity,
      days,
      "days-to-finish": {
        rows: [
          { band: "under-a-week", books: 2, titles },
          { band: "3-months-or-more", books: 1, titles: [{ title: "Middlemarch", days: 120 }] },
        ],
        median: 5,
        quickest: titles[0],
        longest: { title: "Middlemarch", days: 120 },
      },
    });

    const args = { period: "2026", timeZone: "Europe/Berlin" };
    const body = (await h.call(TOOL, args)).json();
    const markdown = (await h.call(TOOL, { ...args, response_format: "markdown" })).text;

    expect(body).toEqual({
      period: "2026",
      timeZone: "Europe/Berlin",
      selection: ALL_BOOKS,
      readingTime,
      books: {
        added: 1,
        finished: 3,
        pagesFinished: 500,
        backlogChange: -2,
        breakdown: [
          { period: "2026-01", added: 1, finished: 2, pagesFinished: 500, backlogChange: -1 },
          { period: "2026-10", added: 0, finished: 1, pagesFinished: 0, backlogChange: -1 },
        ],
      },
      readingDays: 3,
      streaks: { current: 0, longest: 6 },
      daysToFinish: {
        books: 3,
        median: 5,
        quickest: { title: "Emma", days: 3 },
        longest: { title: "Middlemarch", days: 120 },
        bands: [
          { band: "under-a-week", books: 2, titles },
          { band: "3-months-or-more", books: 1, titles: [{ title: "Middlemarch", days: 120 }] },
        ],
      },
      notes: [SESSIONS_ONLY, FINISH_DATE, expect.stringContaining("leave out books without one"), expect.stringContaining("streaks are of all time")],
    });
    expect(markdown).toContain("# Reading activity in 2026");
    expect(markdown).toContain("Total: 1 h 32 min");
    expect(markdown).toContain("| Monday | 1 h | 52 |");
    expect(markdown).toContain("| 22:00 | 1 h 30 min |");
    expect(markdown).toContain("| Period | Added | Finished | Pages finished | Backlog change |");
    expect(markdown).toContain("| 2026-01 | 1 | 2 | 500 | -1 |");
    expect(markdown).toContain("| **Total** | 1 | 3 | 500 | -2 |");
    expect(markdown).toContain("Days with reading: 3");
    expect(markdown).toContain("Longest streak of all time: 6 days");
    expect(markdown).toContain("| 3-months-or-more | 1 | Middlemarch (120) |");
    expect(markdown).toContain("Reading time counts only recorded sessions");
  });

  it("of all time: per year, with the genres", async () => {
    answers({ slots, activity, days, genres: { rows: [{ genre: "Detective stories", seconds: 5400 }] } });

    const args = { period: "all", timeZone: "UTC" };
    const body = (await h.call(TOOL, args)).json();
    const markdown = (await h.call(TOOL, { ...args, response_format: "markdown" })).text;

    expect(body).toEqual({
      period: "all",
      timeZone: "UTC",
      selection: ALL_BOOKS,
      readingTime,
      books: {
        added: 5,
        finished: 4,
        pagesFinished: 700,
        backlogChange: 1,
        breakdown: [
          { period: "2025", added: 4, finished: 1, pagesFinished: 200, backlogChange: 3 },
          { period: "2026", added: 1, finished: 3, pagesFinished: 500, backlogChange: -2 },
        ],
      },
      readingDays: 40,
      streaks: { current: 0, longest: 6 },
      genres: [{ genre: "Detective stories", minutes: 90 }],
      notes: [SESSIONS_ONLY, FINISH_DATE, expect.stringContaining("each of its genres")],
    });
    expect(markdown).toContain("# Reading activity of all time");
    expect(markdown).toContain("| Detective stories | 1 h 30 min |");
  });

  it("of a month: its total, and the sessions per day", async () => {
    answers({ slots, activity, days });

    const args = { period: "2026-10", timeZone: "UTC" };
    const body = (await h.call(TOOL, args)).json();
    const markdown = (await h.call(TOOL, { ...args, response_format: "markdown" })).text;

    expect(body).toEqual({
      period: "2026-10",
      timeZone: "UTC",
      selection: ALL_BOOKS,
      readingTime,
      books: { added: 0, finished: 1, pagesFinished: 0, backlogChange: -1 },
      readingDays: 2,
      sessionsPerDay: { "2026-10-01": 3, "2026-10-02": 1 },
      notes: [SESSIONS_ONLY, FINISH_DATE],
    });
    expect(markdown).toContain("| 2026-10-01 | 3 |");
    expect(markdown).toContain("| **Total** | 0 | 1 | 0 | -1 |");
  });

  it("of a week: its sessions in the time zone, also where the clock changes", async () => {
    // At 01:00 UTC on 25 October 2026, the clock in Berlin goes back from 03:00 to 02:00.
    const session = (bookId: number, title: string, start: string, end: string) => ({ bookId, title, format: "EPUB", start, end });
    answers({
      slots,
      week: {
        rows: [
          session(1, "Emma", "2026-10-18T21:50:00Z", "2026-10-18T22:20:00Z"),
          session(2, "Persuasion", "2026-10-25T00:30:00Z", "2026-10-25T01:30:00.500Z"),
        ],
        truncated: false,
      },
    });

    const args = { period: "2026-W43", timeZone: "Europe/Berlin" };
    const body = (await h.call(TOOL, args)).json();
    const markdown = (await h.call(TOOL, { ...args, response_format: "markdown" })).text;

    expect(body).toEqual({
      period: "2026-W43",
      timeZone: "Europe/Berlin",
      selection: ALL_BOOKS,
      readingTime,
      sessions: [
        { bookId: 1, title: "Emma", start: "2026-10-18T23:50:00+02:00", end: "2026-10-19T00:20:00+02:00" },
        { bookId: 2, title: "Persuasion", start: "2026-10-25T02:30:00+02:00", end: "2026-10-25T02:30:00+01:00" },
      ],
      notes: [SESSIONS_ONLY, expect.stringContaining("began before the week")],
    });
    expect(markdown).toContain("- 2026-10-25 02:30 (+02:00) to 2026-10-25 02:30 (+01:00) · Persuasion (book ID 2)");
  });

  it("give the moments of a session with the offset of the zone", async () => {
    const start = "2026-01-01T03:15:00Z";
    answers({ week: { rows: [{ bookId: 1, title: null, format: "EPUB", start, end: start }], truncated: false } });

    for (const [timeZone, local] of [["UTC", "2026-01-01T03:15:00+00:00"], ["America/New_York", "2025-12-31T22:15:00-05:00"], ["Asia/Kolkata", "2026-01-01T08:45:00+05:30"]]) {
      const { sessions } = (await h.call(TOOL, { period: "2026-W01", timeZone })).json<{ sessions: unknown[] }>();

      expect(sessions, timeZone).toEqual([{ bookId: 1, title: "Untitled", start: local, end: local }]);
    }
  });

  it("without any data are zero, not missing", async () => {
    answers();

    const year = (await h.call(TOOL, { period: "2026", timeZone: "UTC" })).json<Record<string, unknown>>();
    const week = await h.call(TOOL, { period: "2026-W43", timeZone: "UTC" });
    const markdown = (await h.call(TOOL, { period: "2026", timeZone: "UTC", response_format: "markdown" })).text;

    expect(year).toMatchObject({
      readingTime: { minutes: 0, hours: [] },
      books: { added: 0, finished: 0, pagesFinished: 0, backlogChange: 0, breakdown: [] },
      readingDays: 0,
      daysToFinish: { books: 0, bands: [] },
    });
    expect(year.daysToFinish).not.toHaveProperty("median");
    expect(week.json<{ sessions: unknown[] }>().sessions).toEqual([]);
    expect(markdown).toContain("Total: 0 min");
    expect(markdown).not.toContain("| Hour |");
    expect(markdown).not.toContain("No data.\n\n## Books");
  });
});

describe("a week with more sessions than fit", () => {
  const rows = Array.from({ length: 200 }, (_, index) => ({
    bookId: index + 1,
    title: `The Adventures of Sherlock Holmes, volume ${index + 1}, with all the illustrations`,
    format: "EPUB",
    start: new Date(Date.UTC(2026, 9, 19, 0, index * 30)).toISOString(),
    end: new Date(Date.UTC(2026, 9, 19, 0, index * 30 + 20)).toISOString(),
  }));

  it("drops the last sessions, never the figures, and says how many", async () => {
    answers({ week: { rows, truncated: true } });

    for (const response_format of ["json", "markdown"]) {
      const result = await h.call(TOOL, { period: "2026-W43", timeZone: "UTC", response_format });
      const { sessions, omitted, omittedNote, notes, readingTime } = result.structured<{
        sessions: { bookId: number }[];
        omitted: number;
        omittedNote: string;
        notes: string[];
        readingTime: { minutes: number };
      }>();

      expect(result.isError).toBe(false);
      expect(result.text.length).toBeLessThanOrEqual(25_000);
      expect(sessions[0]!.bookId).toBe(1);
      expect(sessions.length + omitted).toBe(200);
      expect(omitted).toBeGreaterThan(0);
      expect(omittedNote).toContain("Output limit reached");
      expect(readingTime.minutes).toBe(0);
      expect(notes).toContainEqual(expect.stringContaining("at most 200 sessions of a week"));
    }
  });
});

describe("the request", () => {
  it("counts only the books of a selection, and names it", async () => {
    answers();
    const facet = "genre:Holmes, Sherlock (Fictitious character)--Fiction";

    const result = await h.call(TOOL, { period: "2026", timeZone: "UTC", facets: [facet] });

    // Grimmory v3.6.0 splits a lone facet at its commas.
    for (const request of h.fake.apiRequests) expect(request.query.getAll("facet"), request.path).toEqual([facet, facet]);
    expect(result.json()).toMatchObject({ selection: `For the facet "${facet}".` });
  });

  it("names the missing permission", async () => {
    answers();
    h.fake.on("GET", `${READING}/activity`, apiError(403, "Access denied"));

    const result = await h.call(TOOL, { period: "2026" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain('This account may not see reading statistics (the "View User Reading Statistics" permission is missing)');
  });

  it("passes on what Grimmory says against a time zone it does not know", async () => {
    answers();
    h.fake.on("GET", `${READING}/slots`, apiError(400, "Unknown time zone: EST"));

    const result = await h.call(TOOL, { timeZone: "EST" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Unknown time zone: EST");
  });
});
