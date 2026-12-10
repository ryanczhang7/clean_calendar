import { describe, expect, it } from "vitest";
import type { Recurrence } from "../../shared/recurrence";
import type { RepeatPattern, RepeatRule } from "./repeatSummary";

// CAL-131 - a repeat rule reads as one sentence.
//
// Oracle partition (Contract, Block 0):
//   AC-1..AC-4 are SETTLED. Every expected sentence below is a string literal
//   read out of the Contract's Blocks 3, 4 and 5 (which read them out of
//   docs/wiki/design/repeat-rules.md and v1's repeatHelper tests). No
//   expected value is built by a formatter here, and repeatHelper is NOT
//   imported: CAL-132 replaces it, and this suite must survive that.
//   AC-5 is a property over the enumerated grids of Block 6, judged by
//   `problems` below, whose negative and positive controls run on the
//   checker alone.
//
// The module is loaded inside each test that needs it (`load`), not at the
// top of the file, so the checker's controls execute even while the module
// does not exist (Block 6, last paragraph). The specifier is held in a
// variable because Vite resolves a literal `import("./x")` when it transforms
// the file, which would fail the whole file before any test ran. The types
// are still the module's own: the type import above and the
// `typeof import(...)` below are compile-time only, erased at runtime.

const MODULE = "./repeatSummary";
const load = () =>
  import(/* @vite-ignore */ MODULE) as Promise<
    typeof import("./repeatSummary")
  >;

const CHICAGO = "America/Chicago";

/** A rule as Block 3 writes it: `until: null` unless an end is shown. */
function rule(
  r: Omit<RepeatRule, "until"> & { until?: string | null },
): RepeatRule {
  return { ...r, until: r.until ?? null };
}

type Row = {
  readonly n: number;
  readonly rule: RepeatRule;
  readonly start: string;
  readonly sentence: string;
};

// ---------------------------------------------------------------------------
// Block 3: the design's twelve examples (AC-1; rows 4 and 7 are AC-3)
// ---------------------------------------------------------------------------

const DESIGN_EXAMPLES: readonly Row[] = [
  {
    n: 1,
    rule: rule({ freq: "daily" }),
    start: "2026-10-13",
    sentence: "Every day",
  },
  {
    n: 2,
    rule: rule({ freq: "daily", interval: 3, count: 10 }),
    start: "2026-10-13",
    sentence: "Every 3 days, 10 times",
  },
  {
    n: 3,
    rule: rule({ freq: "weekly" }),
    start: "2026-10-13",
    sentence: "Every Tuesday",
  },
  {
    n: 4,
    rule: rule({ freq: "weekly", byWeekday: [1, 2, 3, 4, 5] }),
    start: "2026-10-13",
    sentence: "Every weekday",
  },
  {
    n: 5,
    rule: rule({ freq: "weekly", byWeekday: [1, 4] }),
    start: "2026-10-12",
    sentence: "Every week on Monday and Thursday",
  },
  {
    n: 6,
    rule: rule({
      freq: "weekly",
      interval: 2,
      byWeekday: [1, 3, 5],
      until: "2027-03-31",
    }),
    start: "2026-10-12",
    sentence:
      "Every 2 weeks on Monday, Wednesday and Friday, until 31 Mar 2027",
  },
  {
    n: 7,
    rule: rule({ freq: "weekly", interval: 2, byWeekday: [1, 2, 3, 4, 5] }),
    start: "2026-10-13",
    sentence: "Every 2 weeks on weekdays",
  },
  {
    n: 8,
    rule: rule({ freq: "monthly" }),
    start: "2026-10-15",
    sentence: "Every month on day 15",
  },
  {
    n: 9,
    rule: rule({ freq: "monthly", monthly: "nth" }),
    start: "2026-10-20",
    sentence: "Every month on the third Tuesday",
  },
  {
    n: 10,
    rule: rule({ freq: "monthly", interval: 3, monthly: "last", count: 4 }),
    start: "2026-10-30",
    sentence: "Every 3 months on the last Friday, 4 times",
  },
  {
    n: 11,
    rule: rule({ freq: "yearly" }),
    start: "2026-10-14",
    sentence: "Every year on 14 October",
  },
  {
    n: 12,
    rule: rule({ freq: "yearly", interval: 4 }),
    start: "2028-02-29",
    sentence: "Every 4 years on 29 February",
  },
];

// Block 3: the design's other sentences (the select, the summary line, the
// dialog, "What tests assert").
const DESIGN_OTHER: readonly Row[] = [
  {
    n: 13,
    rule: rule({ freq: "monthly" }),
    start: "2026-10-13",
    sentence: "Every month on day 13",
  },
  {
    n: 14,
    rule: rule({ freq: "yearly" }),
    start: "2026-10-13",
    sentence: "Every year on 13 October",
  },
  {
    n: 15,
    rule: rule({
      freq: "weekly",
      interval: 2,
      byWeekday: [1, 4],
      until: "2027-03-31",
    }),
    start: "2026-10-12",
    sentence: "Every 2 weeks on Monday and Thursday, until 31 Mar 2027",
  },
  {
    n: 16,
    rule: rule({ freq: "weekly", interval: 2, byWeekday: [2, 4] }),
    start: "2026-10-13",
    sentence: "Every 2 weeks on Tuesday and Thursday",
  },
  {
    n: 17,
    rule: rule({ freq: "monthly", monthly: "nth" }),
    start: "2026-10-13",
    sentence: "Every month on the second Tuesday",
  },
  {
    n: 18,
    rule: rule({ freq: "monthly", monthly: "last" }),
    start: "2026-10-27",
    sentence: "Every month on the last Tuesday",
  },
];

type PinnedRow = Row & { readonly pins: string };

// Block 3: rows the design's examples cannot see (settled by Block 2).
const UNSEEN: readonly PinnedRow[] = [
  {
    n: 19,
    rule: rule({ freq: "weekly", byWeekday: [0, 1] }),
    start: "2026-10-12",
    sentence: "Every week on Monday and Sunday",
    pins: "days are written Monday first, not in stored order",
  },
  {
    n: 20,
    rule: rule({ freq: "weekly", byWeekday: [0, 6] }),
    start: "2026-10-18",
    sentence: "Every week on Saturday and Sunday",
    pins: "Monday first from a Sunday start",
  },
  {
    n: 21,
    rule: rule({ freq: "weekly", byWeekday: [0, 1, 2, 3, 4, 5, 6] }),
    start: "2026-10-13",
    sentence: "Every day",
    pins: "all seven days, n = 1, read as the design's day form (AC-3)",
  },
  {
    n: 22,
    rule: rule({
      freq: "weekly",
      interval: 2,
      byWeekday: [0, 1, 2, 3, 4, 5, 6],
    }),
    start: "2026-10-13",
    sentence: "Every 2 weeks on every day",
    pins: "all seven days, n > 1, read as the design's day form (AC-3)",
  },
  {
    n: 23,
    rule: rule({ freq: "weekly", interval: 2 }),
    start: "2026-10-13",
    sentence: "Every 2 weeks on Tuesday",
    pins: "one day with n > 1 is that day's name",
  },
  {
    n: 24,
    rule: rule({ freq: "weekly", byWeekday: [1, 2, 3, 4, 5, 6] }),
    start: "2026-10-12",
    sentence:
      "Every week on Monday, Tuesday, Wednesday, Thursday, Friday and Saturday",
    pins: "six days is a list, not the weekday form",
  },
  {
    n: 25,
    rule: rule({ freq: "weekly", byWeekday: [2, 3, 4, 5, 6] }),
    start: "2026-10-13",
    sentence: "Every week on Tuesday, Wednesday, Thursday, Friday and Saturday",
    pins: "five days that are not Monday to Friday are a list",
  },
  {
    n: 26,
    rule: rule({ freq: "weekly", byWeekday: [5, 1, 3, 1, 2, 4] }),
    start: "2026-10-13",
    sentence: "Every weekday",
    pins: "stored order and a repeated day do not matter",
  },
  {
    n: 27,
    rule: rule({ freq: "weekly", byWeekday: [4] }),
    start: "2026-10-12",
    sentence: "Every week on Monday and Thursday",
    pins: "the start's weekday is in the set though the rule omits it",
  },
  {
    n: 28,
    rule: rule({ freq: "weekly", byWeekday: [] }),
    start: "2026-10-12",
    sentence: "Every Monday",
    pins: "an empty set is the start's weekday",
  },
  {
    n: 29,
    rule: rule({ freq: "weekly", byWeekday: [2] }),
    start: "2026-10-13",
    sentence: "Every Tuesday",
    pins: "the editor's one-day rule reads as v1's",
  },
  {
    n: 30,
    rule: rule({ freq: "weekly", interval: 1, byWeekday: [1, 4] }),
    start: "2026-10-12",
    sentence: "Every week on Monday and Thursday",
    pins: "interval 1 reads as the absent interval",
  },
  {
    n: 31,
    rule: rule({ freq: "daily", interval: 99 }),
    start: "2026-10-13",
    sentence: "Every 99 days",
    pins: "the top of the interval range",
  },
  {
    n: 32,
    rule: rule({ freq: "daily", byWeekday: [1, 4], monthly: "last" }),
    start: "2026-10-13",
    sentence: "Every day",
    pins: "a daily rule does not read byWeekday or monthly",
  },
  {
    n: 33,
    rule: rule({ freq: "weekly", monthly: "nth" }),
    start: "2026-10-13",
    sentence: "Every Tuesday",
    pins: "a weekly rule does not read monthly",
  },
  {
    n: 34,
    rule: rule({ freq: "monthly", monthly: "date" }),
    start: "2026-10-31",
    sentence: "Every month on day 31",
    pins: 'monthly "date" written out reads as the absent key',
  },
  {
    n: 35,
    rule: rule({ freq: "monthly", interval: 2 }),
    start: "2026-10-01",
    sentence: "Every 2 months on day 1",
    pins: "day 1 is written 1, not 01",
  },
  {
    n: 36,
    rule: rule({ freq: "monthly", monthly: "nth" }),
    start: "2026-10-07",
    sentence: "Every month on the first Wednesday",
    pins: "day 7 is still the first",
  },
  {
    n: 37,
    rule: rule({ freq: "monthly", monthly: "nth" }),
    start: "2026-10-08",
    sentence: "Every month on the second Thursday",
    pins: "day 8 is the second",
  },
  {
    n: 38,
    rule: rule({ freq: "monthly", monthly: "nth" }),
    start: "2026-10-28",
    sentence: "Every month on the fourth Wednesday",
    pins: "day 28 is still the fourth",
  },
  {
    n: 39,
    rule: rule({ freq: "monthly", monthly: "nth" }),
    start: "2026-10-29",
    sentence: "Every month on the fifth Thursday",
    pins: "day 29 is the fifth (PO decision 5)",
  },
  {
    n: 40,
    rule: rule({ freq: "monthly", monthly: "nth" }),
    start: "2026-09-29",
    sentence: "Every month on the fifth Tuesday",
    pins: "the design's own fifth-Tuesday date",
  },
  {
    n: 41,
    rule: rule({ freq: "monthly", monthly: "last" }),
    start: "2026-10-13",
    sentence: "Every month on the last Tuesday",
    pins: '"last" even when the start is not the last such weekday',
  },
  {
    n: 42,
    rule: rule({ freq: "yearly" }),
    start: "2026-03-01",
    sentence: "Every year on 1 March",
    pins: "the day is unpadded",
  },
  {
    n: 43,
    rule: rule({ freq: "weekly", byWeekday: [0, 1, 2, 3, 4] }),
    start: "2026-10-12",
    sentence: "Every week on Monday, Tuesday, Wednesday, Thursday and Sunday",
    pins: "Sunday to Thursday is a list, not the weekday form (R-1)",
  },
  {
    n: 44,
    rule: rule({ freq: "weekly", interval: 2, byWeekday: [0, 1, 2, 3, 4] }),
    start: "2026-10-12",
    sentence:
      "Every 2 weeks on Monday, Tuesday, Wednesday, Thursday and Sunday",
    pins: "Sunday to Thursday with n > 1 is a list, not weekdays (R-1)",
  },
];

describe("repeatSummary - the design's twelve examples read exactly as the design writes them (AC-1, AC-3)", () => {
  it.each(DESIGN_EXAMPLES)(
    'row $n: a rule starting $start reads "$sentence"',
    async ({ rule: r, start, sentence }) => {
      const { repeatSummary } = await load();
      expect(repeatSummary(r, start)).toBe(sentence);
    },
  );
});

describe("repeatSummary - the design's other sentences (select, summary line, dialog) read exactly (AC-1)", () => {
  it.each(DESIGN_OTHER)(
    'row $n: a rule starting $start reads "$sentence"',
    async ({ rule: r, start, sentence }) => {
      const { repeatSummary } = await load();
      expect(repeatSummary(r, start)).toBe(sentence);
    },
  );
});

describe("repeatSummary - cases the design's examples cannot see, settled by the grammar (AC-1, AC-3)", () => {
  it.each(UNSEEN)(
    'row $n: $pins - starting $start reads "$sentence"',
    async ({ rule: r, start, sentence }) => {
      const { repeatSummary } = await load();
      expect(repeatSummary(r, start)).toBe(sentence);
    },
  );
});

// Block 3, "Month names, all twelve": twenty-four literals, written out.
const YEARLY_FULL_MONTHS: readonly (readonly [string, string])[] = [
  ["2027-01-01", "Every year on 1 January"],
  ["2027-02-01", "Every year on 1 February"],
  ["2027-03-01", "Every year on 1 March"],
  ["2027-04-01", "Every year on 1 April"],
  ["2027-05-01", "Every year on 1 May"],
  ["2027-06-01", "Every year on 1 June"],
  ["2027-07-01", "Every year on 1 July"],
  ["2027-08-01", "Every year on 1 August"],
  ["2027-09-01", "Every year on 1 September"],
  ["2027-10-01", "Every year on 1 October"],
  ["2027-11-01", "Every year on 1 November"],
  ["2027-12-01", "Every year on 1 December"],
];

const UNTIL_SHORT_MONTHS: readonly (readonly [string, string])[] = [
  ["2027-01-09", "Every day, until 9 Jan 2027"],
  ["2027-02-09", "Every day, until 9 Feb 2027"],
  ["2027-03-09", "Every day, until 9 Mar 2027"],
  ["2027-04-09", "Every day, until 9 Apr 2027"],
  ["2027-05-09", "Every day, until 9 May 2027"],
  ["2027-06-09", "Every day, until 9 Jun 2027"],
  ["2027-07-09", "Every day, until 9 Jul 2027"],
  ["2027-08-09", "Every day, until 9 Aug 2027"],
  ["2027-09-09", "Every day, until 9 Sep 2027"],
  ["2027-10-09", "Every day, until 9 Oct 2027"],
  ["2027-11-09", "Every day, until 9 Nov 2027"],
  ["2027-12-09", "Every day, until 9 Dec 2027"],
];

describe("repeatSummary - every month name is the English one the grammar names (AC-1, AC-4)", () => {
  it.each(YEARLY_FULL_MONTHS)(
    'a yearly rule starting %s reads "%s" (full month name)',
    async (start, sentence) => {
      const { repeatSummary } = await load();
      expect(repeatSummary(rule({ freq: "yearly" }), start)).toBe(sentence);
    },
  );

  it.each(UNTIL_SHORT_MONTHS)(
    'a daily rule until %s reads "%s" (three-letter month, Sep not Sept)',
    async (until, sentence) => {
      const { repeatSummary } = await load();
      expect(repeatSummary(rule({ freq: "daily", until }), "2026-10-13")).toBe(
        sentence,
      );
    },
  );
});

describe("repeatPattern - the pattern is the sentence with no end (Block 1, Block 3)", () => {
  const PATTERNS: readonly (readonly [number, string])[] = [
    [2, "Every 3 days"],
    [6, "Every 2 weeks on Monday, Wednesday and Friday"],
    [10, "Every 3 months on the last Friday"],
    [15, "Every 2 weeks on Monday and Thursday"],
    [5, "Every week on Monday and Thursday"],
  ];
  const byN = new Map(
    [...DESIGN_EXAMPLES, ...DESIGN_OTHER].map((row) => [row.n, row]),
  );

  it.each(PATTERNS)(
    'row %i: the pattern drops the end and reads "%s"',
    async (n, pattern) => {
      const { repeatPattern } = await load();
      const row = byN.get(n);
      if (row === undefined) throw new Error(`no row ${n}`);
      expect(repeatPattern(row.rule, row.start)).toBe(pattern);
    },
  );

  it("row 5 has no end, so its pattern equals its summary", async () => {
    const { repeatPattern, repeatSummary } = await load();
    const row = byN.get(5);
    if (row === undefined) throw new Error("no row 5");
    expect(repeatPattern(row.rule, row.start)).toBe(
      repeatSummary(row.rule, row.start),
    );
  });

  it("takes a pattern with no end keys and no zone, as the dialog's draft is", async () => {
    const { repeatPattern } = await load();
    const draft: RepeatPattern = {
      freq: "weekly",
      interval: 2,
      byWeekday: [1, 4],
    };
    expect(repeatPattern(draft, "2026-10-12")).toBe(
      "Every 2 weeks on Monday and Thursday",
    );
  });
});

// ---------------------------------------------------------------------------
// Block 4: AC-2, the three v1 rules as v1 stored them ({ freq, until, tz })
// ---------------------------------------------------------------------------

describe("the three v1 rules read as v1's helper text said (AC-2, Block 4)", () => {
  // Literals copied from src/domain/eventForm.test.ts, the repeatHelper
  // describe (CAL-024). repeatHelper itself is not imported.
  const V1: readonly (readonly [Recurrence, string, string, string])[] = [
    [
      { freq: "daily", until: null, tz: CHICAGO },
      "2026-10-14",
      "Every day",
      'v1: daily reads "Every day"',
    ],
    [
      { freq: "weekly", until: null, tz: CHICAGO },
      "2026-10-14",
      "Every Wednesday",
      "v1: weekly on a start of Wednesday 14 October 2026",
    ],
    [
      { freq: "weekly", until: null, tz: CHICAGO },
      "2026-10-13",
      "Every Tuesday",
      "v1: weekly takes the weekday of the START date",
    ],
    [
      { freq: "yearly", until: null, tz: CHICAGO },
      "2026-10-14",
      "Every year on 14 October",
      "v1: yearly on 14 October",
    ],
    [
      { freq: "yearly", until: null, tz: CHICAGO },
      "2026-03-01",
      "Every year on 1 March",
      "v1: yearly on 1 March writes the day unpadded",
    ],
  ];

  it.each(V1)(
    'a full v1 %o starting %s has the pattern "%s" (%s)',
    async (v1, start, sentence) => {
      const { repeatPattern } = await load();
      expect(repeatPattern(v1, start)).toBe(sentence);
    },
  );

  it.each(V1)(
    'a full v1 %o starting %s with no end has the summary "%s" (%s)',
    async (v1, start, sentence) => {
      const { repeatSummary } = await load();
      expect(repeatSummary(v1, start)).toBe(sentence);
    },
  );

  it('a v1 weekly rule with an end date keeps the pattern "Every Tuesday" and gains the end only in the summary', async () => {
    const { repeatPattern, repeatSummary } = await load();
    const v1: Recurrence = { freq: "weekly", until: "2026-12-31", tz: CHICAGO };
    expect(repeatPattern(v1, "2026-10-13")).toBe("Every Tuesday");
    expect(repeatSummary(v1, "2026-10-13")).toBe(
      "Every Tuesday, until 31 Dec 2026",
    );
  });
});

// ---------------------------------------------------------------------------
// Block 5: AC-4, the end
// ---------------------------------------------------------------------------

type EndRow = {
  readonly rule: RepeatRule;
  readonly start: string;
  readonly summary: string;
  readonly pattern: string;
};

const ENDS: readonly EndRow[] = [
  {
    rule: rule({ freq: "daily", until: "2027-03-31" }),
    start: "2026-10-13",
    summary: "Every day, until 31 Mar 2027",
    pattern: "Every day",
  },
  {
    rule: rule({ freq: "daily", until: "2027-01-01" }),
    start: "2026-10-13",
    summary: "Every day, until 1 Jan 2027",
    pattern: "Every day",
  },
  {
    rule: rule({ freq: "weekly", until: "2026-12-31" }),
    start: "2026-10-13",
    summary: "Every Tuesday, until 31 Dec 2026",
    pattern: "Every Tuesday",
  },
  {
    rule: rule({ freq: "daily", count: 1 }),
    start: "2026-10-13",
    summary: "Every day, 1 time",
    pattern: "Every day",
  },
  {
    rule: rule({ freq: "daily", count: 2 }),
    start: "2026-10-13",
    summary: "Every day, 2 times",
    pattern: "Every day",
  },
  {
    rule: rule({ freq: "yearly", count: 999 }),
    start: "2026-10-14",
    summary: "Every year on 14 October, 999 times",
    pattern: "Every year on 14 October",
  },
  {
    rule: rule({ freq: "monthly", monthly: "last", count: 1 }),
    start: "2026-10-30",
    summary: "Every month on the last Friday, 1 time",
    pattern: "Every month on the last Friday",
  },
  {
    rule: rule({ freq: "weekly", interval: 2, byWeekday: [1, 4], count: 10 }),
    start: "2026-10-12",
    summary: "Every 2 weeks on Monday and Thursday, 10 times",
    pattern: "Every 2 weeks on Monday and Thursday",
  },
  {
    rule: rule({ freq: "daily", until: "2027-03-31", count: 10 }),
    start: "2026-10-13",
    summary: "Every day, until 31 Mar 2027, 10 times",
    pattern: "Every day",
  },
  {
    rule: rule({ freq: "daily", until: "2027-03-31", count: 1 }),
    start: "2026-10-13",
    summary: "Every day, until 31 Mar 2027, 1 time",
    pattern: "Every day",
  },
  {
    rule: rule({ freq: "daily", until: "0202-03-31" }),
    start: "2026-10-13",
    summary: "Every day, until 31 Mar 0202",
    pattern: "Every day",
  },
  {
    rule: rule({ freq: "daily", until: "soon" }),
    start: "2026-10-13",
    summary: "Every day",
    pattern: "Every day",
  },
  {
    rule: rule({ freq: "daily", until: "2027-02-30" }),
    start: "2026-10-13",
    summary: "Every day",
    pattern: "Every day",
  },
  {
    rule: rule({ freq: "daily", until: "", count: 3 }),
    start: "2026-10-13",
    summary: "Every day, 3 times",
    pattern: "Every day",
  },
];

describe("repeatSummary - each sentence ends as the grammar's end line says (AC-4, Block 5)", () => {
  it.each(ENDS)(
    'until $rule.until, count $rule.count: the summary reads "$summary"',
    async ({ rule: r, start, summary }) => {
      const { repeatSummary } = await load();
      expect(repeatSummary(r, start)).toBe(summary);
    },
  );

  it.each(ENDS)(
    'until $rule.until, count $rule.count: the pattern carries no end and reads "$pattern"',
    async ({ rule: r, start, pattern }) => {
      const { repeatPattern } = await load();
      expect(repeatPattern(r, start)).toBe(pattern);
    },
  );
});

describe("a start that is not a real calendar date throws a RangeError (Block 1, PO decision 8)", () => {
  const BAD_STARTS = [
    "",
    "2026-10-1",
    "13/10/2026",
    "2026-02-30",
    "2026-13-01",
    "2026-10-13T09:00",
    " 2026-10-13",
  ];
  const RULES: readonly (readonly [string, RepeatRule])[] = [
    ["daily", rule({ freq: "daily" })],
    ["weekly", rule({ freq: "weekly" })],
  ];
  const CASES = RULES.flatMap(([name, r]) =>
    BAD_STARTS.map((start) => [name, JSON.stringify(start), r, start] as const),
  );

  it.each(CASES)(
    "repeatSummary of a %s rule throws RangeError for the start %s",
    async (_name, _shown, r, start) => {
      const { repeatSummary } = await load();
      expect(() => repeatSummary(r, start)).toThrow(RangeError);
    },
  );

  it.each(CASES)(
    "repeatPattern of a %s rule throws RangeError for the start %s",
    async (_name, _shown, r, start) => {
      const { repeatPattern } = await load();
      expect(() => repeatPattern(r, start)).toThrow(RangeError);
    },
  );
});

// ---------------------------------------------------------------------------
// Block 6: AC-5, the checker, its controls, and the property
// ---------------------------------------------------------------------------

const D = "(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day";
const L = `${D}(?:, ${D})* and ${D}`;
const M =
  "(?:January|February|March|April|May|June|July|August|September|October|November|December)";
const m = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
const N = String.raw`(?:[2-9]|[1-9]\d)`;

/** Block 6, check 5: the grammar, anchored at both ends. */
const GRAMMAR = new RegExp(
  `^Every (?:day|${N} days|${D}|weekday|week on ${L}|${N} weeks on (?:${D}|${L}|weekdays|every day)|(?:month|${N} months) on (?:day [1-9]\\d?|the (?:first|second|third|fourth|fifth|last) ${D})|(?:year|${N} years) on [1-9]\\d? ${M})(?:, until [1-9]\\d? ${m} \\d{4})?(?:, (?:1 time|(?:[2-9]|[1-9]\\d{1,2}) times))?$`,
);

const PLACEHOLDERS = [
  "{",
  "}",
  "undefined",
  "null",
  "NaN",
  "Invalid",
  "[object",
] as const;

type Problem = { readonly check: 1 | 2 | 3 | 4 | 5; readonly what: string };

/** Block 6's checker: every problem it finds in one sentence. */
function problems(sentence: unknown): Problem[] {
  if (typeof sentence !== "string" || sentence.length === 0) {
    return [{ check: 1, what: "not a non-empty string" }];
  }
  const found: Problem[] = [];
  if (sentence.includes("  ")) {
    found.push({ check: 2, what: "two spaces in a row" });
  }
  for (const p of PLACEHOLDERS) {
    if (sentence.includes(p)) {
      found.push({ check: 3, what: `placeholder ${JSON.stringify(p)}` });
    }
  }
  if (sentence !== sentence.trim()) {
    found.push({ check: 4, what: "leading or trailing whitespace" });
  }
  if (!GRAMMAR.test(sentence)) {
    found.push({ check: 5, what: "does not match the grammar" });
  }
  return found;
}

describe("the AC-5 checker refuses each broken sentence by the check its row names (negative controls)", () => {
  const CONTROLS: readonly (readonly [string, string, readonly number[]])[] = [
    ["", "a frequency with no branch", [1]],
    [
      "Every  2 weeks on Monday and Thursday",
      "joins parts with a space when one is empty",
      [2],
    ],
    [
      "Every 2 weeks on Monday,  Wednesday and Friday",
      "a doubled space in the list join",
      [2],
    ],
    ["Every {n} days", "a template never filled", [3]],
    ["Every undefined", "a day name looked up by the wrong number", [3]],
    ["Every NaN days", "an interval read from a missing key", [3]],
    ["Every day, until Invalid Date", "an end date formatted unchecked", [3]],
    ["Every month on day 13 ", "a space left where the end would go", [4]],
    ["every day", "the chip's lower-casing leaking in", [5]],
    ["Every 1 days", "interval 1 written out as a number", [5]],
    ["Every day, 1 times", "the singular missed", [5]],
    ["Every week on Monday", "one day, n = 1, written as a list", [5]],
    ["Every month", "v1's interim text for a monthly rule", [5]],
    [
      "Every 2 weeks on Monday, Wednesday, and Friday",
      'a comma before "and"',
      [5],
    ],
    ["Every 2 weeks on Monday and ", "a list built over an empty slot", [4, 5]],
  ];

  it("has all fifteen controls of Block 6", () => {
    expect(CONTROLS).toHaveLength(15);
  });

  it.each(CONTROLS)(
    "refuses %j (%s) with check %j",
    (sentence, _impl, mustFire) => {
      const fired = problems(sentence).map((p) => p.check);
      for (const check of mustFire) {
        expect(fired).toContain(check);
      }
    },
  );
});

describe("the AC-5 checker accepts every design sentence (positive controls)", () => {
  const POSITIVE = [...DESIGN_EXAMPLES, ...DESIGN_OTHER];

  it("has all eighteen design sentences of Block 3", () => {
    expect(POSITIVE.map((row) => row.n)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
    ]);
  });

  it.each(POSITIVE)('accepts row $n, "$sentence", with no problem', (row) => {
    expect(problems(row.sentence)).toEqual([]);
  });
});

// --- The enumerated domain (Block 6) ---------------------------------------

type Ending = Pick<Recurrence, "until" | "count">;

/** E: never; an end date; a count of 1, 10, 999. */
const ENDINGS: readonly Ending[] = [
  { until: null },
  { until: "2027-03-31" },
  { until: null, count: 1 },
  { until: null, count: 10 },
  { until: null, count: 999 },
];
const NEVER = ENDINGS[0] as Ending;

const pad = (n: number) => String(n).padStart(2, "0");

/** W: 448 weekday sets, each containing its start's weekday. */
function weekdaySets(): { start: string; byWeekday: number[] }[] {
  const sets: { start: string; byWeekday: number[] }[] = [];
  for (let i = 0; i < 7; i++) {
    const start = `2026-10-${12 + i}`; // 12 Monday ... 18 Sunday
    const startDay = (1 + i) % 7; // 0 is Sunday
    const others = [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== startDay);
    for (let mask = 0; mask < 64; mask++) {
      const days = others.filter((_, bit) => (mask >> bit) & 1);
      days.push(startDay);
      days.sort((a, b) => a - b);
      sets.push({ start, byWeekday: days });
    }
  }
  return sets;
}

/** Every date of 2028, a leap year: 366 `yyyy-MM-dd` strings. */
function datesOf2028(): string[] {
  const out: string[] = [];
  for (let t = Date.UTC(2028, 0, 1); t < Date.UTC(2029, 0, 1); t += 864e5) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

const MONTHLY_MODES: readonly (Recurrence["monthly"] | "absent")[] = [
  "absent",
  "date",
  "nth",
  "last",
];

function monthlyPart(
  mode: Recurrence["monthly"] | "absent",
): Pick<Recurrence, "monthly"> {
  return mode === "absent" || mode === undefined ? {} : { monthly: mode };
}

function intervalPart(n: number | undefined): Pick<Recurrence, "interval"> {
  return n === undefined ? {} : { interval: n };
}

type Shape = { readonly rule: RepeatRule; readonly start: string };

function gridA(): Shape[] {
  const W = weekdaySets();
  const intervals: (number | undefined)[] = [undefined];
  for (let n = 1; n <= 99; n++) intervals.push(n);
  const out: Shape[] = [];
  for (const n of intervals) {
    const iv = intervalPart(n);
    out.push({ rule: { freq: "daily", ...iv, ...NEVER }, start: "2026-10-13" });
    for (const w of W) {
      out.push({
        rule: { freq: "weekly", ...iv, byWeekday: w.byWeekday, ...NEVER },
        start: w.start,
      });
    }
    for (const mode of MONTHLY_MODES) {
      for (let d = 1; d <= 31; d++) {
        out.push({
          rule: { freq: "monthly", ...iv, ...monthlyPart(mode), ...NEVER },
          start: `2026-10-${pad(d)}`,
        });
      }
    }
    for (let mo = 1; mo <= 12; mo++) {
      out.push({
        rule: { freq: "yearly", ...iv, ...NEVER },
        start: `2028-${pad(mo)}-01`,
      });
    }
    out.push({
      rule: { freq: "yearly", ...iv, ...NEVER },
      start: "2028-02-29",
    });
  }
  return out;
}

function gridB(): Shape[] {
  const out: Shape[] = [];
  const dates = datesOf2028();
  for (const n of [undefined, 1, 2, 99]) {
    const iv = intervalPart(n);
    for (const end of ENDINGS) {
      for (const start of dates) {
        out.push({ rule: { freq: "weekly", ...iv, ...end }, start });
        for (const mode of MONTHLY_MODES) {
          out.push({
            rule: { freq: "monthly", ...iv, ...monthlyPart(mode), ...end },
            start,
          });
        }
        out.push({ rule: { freq: "yearly", ...iv, ...end }, start });
      }
    }
  }
  return out;
}

function gridC(): Shape[] {
  const out: Shape[] = [];
  const W = weekdaySets();
  for (const n of [undefined, 2]) {
    const iv = intervalPart(n);
    for (const end of ENDINGS) {
      for (const w of W) {
        out.push({
          rule: { freq: "weekly", ...iv, byWeekday: w.byWeekday, ...end },
          start: w.start,
        });
      }
    }
  }
  return out;
}

type Api = Awaited<ReturnType<typeof load>>;

/**
 * Runs the checker and the two relations over a grid, collecting every
 * failure (one assertion per grid, not one per sentence).
 */
function sweep(api: Api, grid: readonly Shape[]) {
  const failures: string[] = [];
  let checked = 0;
  for (const { rule: r, start } of grid) {
    const summary = api.repeatSummary(r, start);
    const pattern = api.repeatPattern(r, start);
    checked++;
    const found = problems(summary).map((p) => `check ${p.check}: ${p.what}`);
    if (typeof pattern !== "string" || !summary.startsWith(pattern)) {
      found.push("the summary does not start with the pattern");
    }
    const never = r.until === null && r.count === undefined;
    if ((summary === pattern) !== never) {
      found.push(
        never
          ? "the summary differs from the pattern though the rule never ends"
          : "the summary equals the pattern though the rule has an end",
      );
    }
    if (found.length > 0 && failures.length < 5) {
      failures.push(
        `${JSON.stringify(r)} from ${start} -> ${JSON.stringify(summary)} / pattern ${JSON.stringify(pattern)}: ${found.join("; ")}`,
      );
    }
  }
  return { checked, failures };
}

// Budget: Block 6 measured the whole 107,000-sentence property at about
// 0.3 s plain (PLANNED, a reference function, not this module). Coverage
// instrumentation and a CI runner slow that several-fold; the budget below
// keeps a 10 s floor per grid and scales with the grid's size, so a larger
// grid in a later story is not judged against today's number.
const budgetMs = (sentences: number) =>
  10_000 * Math.max(1, sentences / 58_600);

describe("any rule the editor can produce reads as a well-formed sentence (AC-5, Block 6)", () => {
  it("enumerates 107,000 sentences across the three grids", () => {
    const a = gridA().length;
    const b = gridB().length;
    const c = gridC().length;
    expect(weekdaySets()).toHaveLength(448);
    expect(datesOf2028()).toHaveLength(366);
    expect([a, b, c]).toEqual([58_600, 43_920, 4_480]);
    expect(a + b + c).toBe(107_000);
  });

  it(
    "grid A, every interval 1 to 99 and absent, on every shape: 58,600 sentences, none refused",
    async () => {
      const result = sweep(await load(), gridA());
      expect(result.failures).toEqual([]);
      expect(result.checked).toBe(58_600);
    },
    budgetMs(58_600),
  );

  it(
    "grid B, every date of 2028 and every ending: 43,920 sentences, none refused",
    async () => {
      const result = sweep(await load(), gridB());
      expect(result.failures).toEqual([]);
      expect(result.checked).toBe(43_920);
    },
    budgetMs(43_920),
  );

  it(
    "grid C, every weekday set and every ending: 4,480 sentences, none refused",
    async () => {
      const result = sweep(await load(), gridC());
      expect(result.failures).toEqual([]);
      expect(result.checked).toBe(4_480);
    },
    budgetMs(4_480),
  );
});
