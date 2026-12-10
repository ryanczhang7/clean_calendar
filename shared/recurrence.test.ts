import { describe, expect, it } from "vitest";
import {
  expand,
  type Freq,
  isDated,
  type Occurrence,
  type Override,
  type Range,
  type Recurrence,
  type Series,
} from "./recurrence.ts";
import fixture from "./tests/recurrence-fixtures.json";

// CAL-023. The fixture is the shared oracle (AC-1..AC-6 under both runtimes,
// AC-7); the inline cases below pin the mechanical rules of Contract Blocks
// 3-6. Every expected instant is hand-computed from London's published
// offsets (story, ## Test plan). Nothing here reads the host zone: every zone
// is recurrence.tz and every instant is written in UTC.
// CAL-120 (bottom of the file): a series repeats on `startTz ?? recurrence.tz`,
// and an all-day series with both dates is expanded by its dates alone. Its
// zone-invariance cases are the only ones here that set the process zone.

type Wire<T> = {
  [K in keyof T]: T[K] extends Date
    ? string
    : T[K] extends Date | null
      ? string | null
      : T[K];
};

type FixtureCase = {
  name: string;
  series: Omit<Wire<Series>, "recurrence"> & { recurrence: Recurrence };
  overrides: Wire<Override>[];
  range: Wire<Range>;
  expected: Wire<Occurrence>[];
};

const at = (iso: string): Date => new Date(iso);
const atOrNull = (iso: string | null): Date | null =>
  iso === null ? null : new Date(iso);

function parseSeries(raw: FixtureCase["series"]): Series {
  return { ...raw, startsAt: at(raw.startsAt), endsAt: at(raw.endsAt) };
}

function parseOverride(raw: Wire<Override>): Override {
  return {
    ...raw,
    startsAt: atOrNull(raw.startsAt),
    endsAt: atOrNull(raw.endsAt),
  };
}

function parseRange(raw: Wire<Range>): Range {
  return { start: at(raw.start), end: at(raw.end) };
}

// Spreads every key the occurrence carries, so an extra field fails the
// strict comparison; toISOString throws if startsAt/endsAt is not a Date.
function serialise(occurrences: Occurrence[]): Wire<Occurrence>[] {
  return occurrences.map((o) => ({
    ...o,
    startsAt: o.startsAt.toISOString(),
    endsAt: o.endsAt.toISOString(),
  }));
}

const cases = (fixture as { cases: FixtureCase[] }).cases;

describe("recurrence fixture (shared with the Deno suite, AC-7)", () => {
  it("carries at least one case for every one of AC-1 to AC-6", () => {
    for (const ac of ["AC-1", "AC-2", "AC-3", "AC-4", "AC-5", "AC-6"]) {
      expect(cases.some((c) => c.name.includes(ac))).toBe(true);
    }
  });

  // CAL-120 Contract, Block 6 (AC-5): the story's own cases, anchored on the
  // start of the name so "AC-1" alone (a v1 case) does not satisfy it.
  it("carries a case whose name starts with each of CAL-120 AC-1 to CAL-120 AC-4", () => {
    const missing = ["AC-1", "AC-2", "AC-3", "AC-4"]
      .map((ac) => `CAL-120 ${ac}`)
      .filter((prefix) => !cases.some((c) => c.name.startsWith(prefix)));
    expect(missing).toStrictEqual([]);
  });

  for (const c of cases) {
    it(c.name, () => {
      const got = expand(
        parseSeries(c.series),
        c.overrides.map(parseOverride),
        parseRange(c.range),
      );
      expect(serialise(got)).toStrictEqual(c.expected);
    });
  }
});

// --- inline mechanical pins ------------------------------------------------

const LONDON = "Europe/London";

function series(overrides: Partial<Series> & Pick<Series, "recurrence">) {
  const base: Series = {
    id: "s1",
    title: "Gym",
    kindId: "k1",
    // Monday 12 October 2026 09:00-10:00 BST (+01:00)
    startsAt: at("2026-10-12T08:00:00.000Z"),
    endsAt: at("2026-10-12T09:00:00.000Z"),
    allDay: false,
    location: null,
    notes: null,
    recurrence: overrides.recurrence,
  };
  return { ...base, ...overrides };
}

const weekly = (until: string | null = null, tz = LONDON): Recurrence => ({
  freq: "weekly",
  until,
  tz,
});

function override(
  occurrenceDate: string,
  fields: Partial<Omit<Override, "occurrenceDate">> = {},
): Override {
  return {
    occurrenceDate,
    cancelled: false,
    title: null,
    kindId: null,
    startsAt: null,
    endsAt: null,
    allDay: null,
    location: null,
    notes: null,
    ...fields,
  };
}

const range = (start: string, end: string): Range => ({
  start: at(start),
  end: at(end),
});

const starts = (os: Occurrence[]) => os.map((o) => o.startsAt.toISOString());
const dates = (os: Occurrence[]) => os.map((o) => o.occurrenceDate);

describe("occurrence 0 is the series itself (Block 3)", () => {
  it("returns the series' own start and end instants byte for byte, milliseconds included, even when tz is not the zone the instant was written in", () => {
    const s = series({
      startsAt: at("2026-10-12T08:17:23.456Z"),
      endsAt: at("2026-10-12T09:41:07.891Z"),
      title: "Odd",
      kindId: "k9",
      location: "Room 4",
      notes: "n",
      recurrence: { freq: "daily", until: null, tz: "Asia/Kolkata" },
    });
    const [first] = expand(
      s,
      [],
      range("2026-10-12T00:00:00.000Z", "2026-10-12T12:00:00.000Z"),
    );
    expect(first).toBeDefined();
    expect(first?.startsAt.getTime()).toBe(s.startsAt.getTime());
    expect(first?.endsAt.getTime()).toBe(s.endsAt.getTime());
    expect(first).toMatchObject({
      seriesId: "s1",
      title: "Odd",
      kindId: "k9",
      allDay: false,
      location: "Room 4",
      notes: "n",
      // 08:17Z is 13:47 in Kolkata (+05:30), still 12 October there
      occurrenceDate: "2026-10-12",
    });
  });

  it("keeps the wall-clock hours, minutes and seconds of the start in tz for later occurrences", () => {
    // 13:47:23 IST (+05:30, no DST) every day = 08:17:23Z
    const s = series({
      startsAt: at("2026-10-12T08:17:23.000Z"),
      endsAt: at("2026-10-12T08:47:23.000Z"),
      recurrence: { freq: "daily", until: null, tz: "Asia/Kolkata" },
    });
    const got = expand(
      s,
      [],
      range("2026-10-13T00:00:00.000Z", "2026-10-15T00:00:00.000Z"),
    );
    expect(starts(got)).toEqual([
      "2026-10-13T08:17:23.000Z",
      "2026-10-14T08:17:23.000Z",
    ]);
  });
});

describe("zone is recurrence.tz, never the host (Block 3, Block 7)", () => {
  it("keeps 09:00 New York wall time across the US end of DST on 1 November 2026 (13:00Z EDT, then 14:00Z EST)", () => {
    // Monday 26 October 2026 09:00 EDT (-04:00) = 13:00Z
    const s = series({
      startsAt: at("2026-10-26T13:00:00.000Z"),
      endsAt: at("2026-10-26T14:00:00.000Z"),
      recurrence: weekly(null, "America/New_York"),
    });
    const got = expand(
      s,
      [],
      range("2026-10-26T00:00:00.000Z", "2026-11-10T00:00:00.000Z"),
    );
    expect(starts(got)).toEqual([
      "2026-10-26T13:00:00.000Z",
      "2026-11-02T14:00:00.000Z",
      "2026-11-09T14:00:00.000Z",
    ]);
  });

  it("dates each occurrence in tz, not in UTC: 20:00 Los Angeles on 12 October is 03:00Z on the 13th but occurrenceDate 2026-10-12", () => {
    // 20:00 PDT (-07:00) = 03:00Z next day
    const s = series({
      startsAt: at("2026-10-13T03:00:00.000Z"),
      endsAt: at("2026-10-13T04:00:00.000Z"),
      recurrence: weekly(null, "America/Los_Angeles"),
    });
    const got = expand(
      s,
      [],
      range("2026-10-13T00:00:00.000Z", "2026-10-21T00:00:00.000Z"),
    );
    expect(dates(got)).toEqual(["2026-10-12", "2026-10-19"]);
    expect(starts(got)).toEqual([
      "2026-10-13T03:00:00.000Z",
      "2026-10-20T03:00:00.000Z",
    ]);
  });

  it("compares until against the occurrence's date in tz: until 2026-10-19 keeps the Los Angeles evening of the 19th (03:00Z on the 20th)", () => {
    const s = series({
      startsAt: at("2026-10-13T03:00:00.000Z"),
      endsAt: at("2026-10-13T04:00:00.000Z"),
      recurrence: weekly("2026-10-19", "America/Los_Angeles"),
    });
    const got = expand(
      s,
      [],
      range("2026-10-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"),
    );
    expect(dates(got)).toEqual(["2026-10-12", "2026-10-19"]);
  });
});

describe("DST resolution of a shifted wall time (Block 3)", () => {
  it("resolves a wall time that does not exist (01:30 on 29 March 2026 in London) with the pre-transition offset, to 01:30Z", () => {
    // Daily 01:30-03:30 London, from Friday 27 March 2026 (GMT, +00:00).
    // 29 March: clocks go 01:00 GMT -> 02:00 BST at 01:00Z, so 01:30 is
    // skipped; the GMT reading gives 01:30Z. two hours after the start, 04:30 BST = 03:30Z.
    const s = series({
      startsAt: at("2026-03-27T01:30:00.000Z"),
      endsAt: at("2026-03-27T03:30:00.000Z"),
      recurrence: { freq: "daily", until: null, tz: LONDON },
    });
    const got = expand(
      s,
      [],
      range("2026-03-28T12:00:00.000Z", "2026-03-30T00:00:00.000Z"),
    );
    expect(dates(got)).toEqual(["2026-03-29"]);
    expect(got[0]?.startsAt.toISOString()).toBe("2026-03-29T01:30:00.000Z");
    expect(got[0]?.endsAt.toISOString()).toBe("2026-03-29T03:30:00.000Z");
  });

  it("resolves a wall time that exists twice (01:30 on 25 October 2026 in London) to the earlier, BST, instant 00:30Z", () => {
    // Daily 01:30-02:30 London from Saturday 24 October (BST): 00:30Z-01:30Z.
    // 25 October: 01:30 occurs at 00:30Z (BST) and 01:30Z (GMT); earlier wins.
    // 02:30 occurs once, in GMT: 02:30Z.
    const s = series({
      startsAt: at("2026-10-24T00:30:00.000Z"),
      endsAt: at("2026-10-24T01:30:00.000Z"),
      recurrence: { freq: "daily", until: null, tz: LONDON },
    });
    const got = expand(
      s,
      [],
      range("2026-10-24T12:00:00.000Z", "2026-10-25T12:00:00.000Z"),
    );
    expect(dates(got)).toEqual(["2026-10-25"]);
    expect(got[0]?.startsAt.toISOString()).toBe("2026-10-25T00:30:00.000Z");
    expect(got[0]?.endsAt.toISOString()).toBe("2026-10-25T02:30:00.000Z");
  });

  it("shifts the end in wall time, not by elapsed ms: a two-day all-day event over the change still ends at local midnight two days later (49 hours elapsed)", () => {
    // Saturday 17 - Sunday 18 October 2026, all day: local midnight BST.
    // start 2026-10-17 00:00 BST = 16T23:00Z; end 2026-10-19 00:00 BST = 18T23:00Z.
    // k=1: 24 Oct 00:00 BST = 23T23:00Z; 26 Oct 00:00 GMT = 26T00:00Z (49h).
    // k=2: 31 Oct 00:00 GMT = 31T00:00Z; 2 Nov 00:00 GMT = 02T00:00Z.
    const s = series({
      title: "Weekend away",
      allDay: true,
      startsAt: at("2026-10-16T23:00:00.000Z"),
      endsAt: at("2026-10-18T23:00:00.000Z"),
      recurrence: weekly(),
    });
    const got = expand(
      s,
      [],
      range("2026-10-20T00:00:00.000Z", "2026-11-03T00:00:00.000Z"),
    );
    expect(
      got.map((o) => [
        o.occurrenceDate,
        o.startsAt.toISOString(),
        o.endsAt.toISOString(),
      ]),
    ).toEqual([
      ["2026-10-24", "2026-10-23T23:00:00.000Z", "2026-10-26T00:00:00.000Z"],
      ["2026-10-31", "2026-10-31T00:00:00.000Z", "2026-11-02T00:00:00.000Z"],
    ]);
    expect(got.every((o) => o.allDay)).toBe(true);
  });
});

// CAL-079. A shifted start in a spring-forward gap. US clocks, 8 March 2026:
// 02:00 EST (-05:00) becomes 03:00 EDT (-04:00) at 07:00Z. Every instant is
// read out of the story's criteria and Contract Block 3, not derived here.
describe("CAL-079: a start in a spring-forward gap (Contract Block 2)", () => {
  const NEW_YORK = "America/New_York";
  const MARCH_8 = () =>
    range("2026-03-08T00:00:00.000Z", "2026-03-09T00:00:00.000Z");
  const nightShift = (startsAt: string, endsAt: string) =>
    series({
      startsAt: at(startsAt),
      endsAt: at(endsAt),
      recurrence: { freq: "daily", until: null, tz: NEW_YORK },
    });

  it("AC-1: starts the 8 March occurrence of a daily 02:30 New York series at 07:30Z, the pre-transition (EST) reading, not the evening before", () => {
    const got = expand(
      nightShift("2026-03-07T07:30:00.000Z", "2026-03-07T08:00:00.000Z"),
      [],
      MARCH_8(),
    );
    expect(dates(got)).toEqual(["2026-03-08"]);
    expect(starts(got)).toEqual(["2026-03-08T07:30:00.000Z"]);
  });

  it("AC-2: a daily 02:15-03:15 New York series has no occurrence on 8 March ending at or before its start, and that one is 07:15Z to 08:15Z", () => {
    const got = expand(
      nightShift("2026-03-07T07:15:00.000Z", "2026-03-07T08:15:00.000Z"),
      [],
      MARCH_8(),
    );
    expect(got.length).toBeGreaterThan(0);
    const notAfterStart = got
      .filter((o) => !(o.endsAt.getTime() > o.startsAt.getTime()))
      .map((o) => [
        o.occurrenceDate,
        o.startsAt.toISOString(),
        o.endsAt.toISOString(),
      ]);
    expect(notAfterStart).toEqual([]);
    expect(
      got.map((o) => [
        o.occurrenceDate,
        o.startsAt.toISOString(),
        o.endsAt.toISOString(),
      ]),
    ).toEqual([
      ["2026-03-08", "2026-03-08T07:15:00.000Z", "2026-03-08T08:15:00.000Z"],
    ]);
  });

  it("AC-3: occurrence 0 of a weekly London series stored at the second 01:30 of 25 October 2026 starts at exactly 01:30Z (GMT), not the BST 00:30Z, and 1 November at 01:30Z", () => {
    const got = expand(
      series({
        startsAt: at("2026-10-25T01:30:00.000Z"),
        endsAt: at("2026-10-25T02:30:00.000Z"),
        recurrence: weekly(),
      }),
      [],
      range("2026-10-24T00:00:00.000Z", "2026-11-02T00:00:00.000Z"),
    );
    expect(dates(got)).toEqual(["2026-10-25", "2026-11-01"]);
    expect(starts(got)).toEqual([
      "2026-10-25T01:30:00.000Z",
      "2026-11-01T01:30:00.000Z",
    ]);
  });
});

// CAL-083. An all-day series is read as whole local dates (Contract Block 2,
// PO-1 candidate a). Cuba, 8 March 2026: 00:00 CST (-05:00) becomes 01:00 CDT
// (-04:00) at 05:00Z. Every instant is read out of Contract Block 4, not
// derived here.
describe("CAL-083: an all-day series stored beside a midnight clock change (Contract Block 2)", () => {
  const HAVANA = "America/Havana";
  const triples = (os: Occurrence[]) =>
    os.map((o) => [
      o.occurrenceDate,
      o.startsAt.toISOString(),
      o.endsAt.toISOString(),
    ]);

  it("T1: a daily three-day all-day Havana row (5-7 March 2026) keeps its count of dates: the occurrences starting 6, 7 and 8 March end at the first instant of 9, 10 and 11 March (04:00Z), not an hour later", () => {
    const got = expand(
      series({
        title: "Festival",
        allDay: true,
        startsAt: at("2026-03-05T05:00:00.000Z"),
        endsAt: at("2026-03-08T05:00:00.000Z"),
        recurrence: { freq: "daily", until: null, tz: HAVANA },
      }),
      [],
      range("2026-03-08T05:00:00.000Z", "2026-03-09T04:00:00.000Z"),
    );
    expect(triples(got)).toEqual([
      ["2026-03-06", "2026-03-06T05:00:00.000Z", "2026-03-09T04:00:00.000Z"],
      ["2026-03-07", "2026-03-07T05:00:00.000Z", "2026-03-10T04:00:00.000Z"],
      ["2026-03-08", "2026-03-08T05:00:00.000Z", "2026-03-11T04:00:00.000Z"],
    ]);
  });

  it("T2: a timed daily Havana row on the same two instants as the all-day H7 row (7 March 05:00Z to 8 March 05:00Z, allDay false) is unchanged: the wall rule still gives 8 March ending 06:00Z and 9 and 10 March ending 05:00Z", () => {
    const got = expand(
      series({
        allDay: false,
        startsAt: at("2026-03-07T05:00:00.000Z"),
        endsAt: at("2026-03-08T05:00:00.000Z"),
        recurrence: { freq: "daily", until: null, tz: HAVANA },
      }),
      [],
      range("2026-03-09T05:00:00.000Z", "2026-03-11T04:00:00.000Z"),
    );
    expect(triples(got)).toEqual([
      ["2026-03-08", "2026-03-08T05:00:00.000Z", "2026-03-09T06:00:00.000Z"],
      ["2026-03-09", "2026-03-09T04:00:00.000Z", "2026-03-10T05:00:00.000Z"],
      ["2026-03-10", "2026-03-10T04:00:00.000Z", "2026-03-11T05:00:00.000Z"],
    ]);
    expect(got.every((o) => !o.allDay)).toBe(true);
  });

  it("T3 (PO-2 A): an all-day daily row whose stored instants are not local midnights in tz (00:00Z, i.e. 19:00 New York) stays on the wall rule and is not snapped to whole dates: 19:00 to 19:00 local across 8 March 2026", () => {
    const got = expand(
      series({
        allDay: true,
        startsAt: at("2026-03-01T00:00:00.000Z"),
        endsAt: at("2026-03-02T00:00:00.000Z"),
        recurrence: { freq: "daily", until: null, tz: "America/New_York" },
      }),
      [],
      range("2026-03-08T00:00:00.000Z", "2026-03-10T00:00:00.000Z"),
    );
    expect(triples(got)).toEqual([
      ["2026-03-07", "2026-03-08T00:00:00.000Z", "2026-03-08T23:00:00.000Z"],
      ["2026-03-08", "2026-03-08T23:00:00.000Z", "2026-03-09T23:00:00.000Z"],
      ["2026-03-09", "2026-03-09T23:00:00.000Z", "2026-03-10T23:00:00.000Z"],
    ]);
  });

  it("T4 (PO-2 A, end half): an all-day daily UTC row whose start is a local midnight but whose end is not (29 March 2026 00:00Z to 23:00Z) stays on the wall rule: 30 and 31 March each run 00:00Z to 23:00Z, and 30 March is not lost", () => {
    const got = expand(
      series({
        allDay: true,
        startsAt: at("2026-03-29T00:00:00.000Z"),
        endsAt: at("2026-03-29T23:00:00.000Z"),
        recurrence: { freq: "daily", until: null, tz: "UTC" },
      }),
      [],
      range("2026-03-30T00:00:00.000Z", "2026-04-01T00:00:00.000Z"),
    );
    expect(triples(got)).toEqual([
      ["2026-03-30", "2026-03-30T00:00:00.000Z", "2026-03-30T23:00:00.000Z"],
      ["2026-03-31", "2026-03-31T00:00:00.000Z", "2026-03-31T23:00:00.000Z"],
    ]);
  });

  it("T5 (PO-2 A, start half): an all-day daily UTC row whose end is a local midnight but whose start is not (24 October 2026 23:00Z to 26 October 00:00Z) stays on the wall rule: every later start stays at 23:00Z and is not snapped to 00:00Z", () => {
    const got = expand(
      series({
        allDay: true,
        startsAt: at("2026-10-24T23:00:00.000Z"),
        endsAt: at("2026-10-26T00:00:00.000Z"),
        recurrence: { freq: "daily", until: null, tz: "UTC" },
      }),
      [],
      range("2026-10-26T00:00:00.000Z", "2026-10-28T00:00:00.000Z"),
    );
    expect(triples(got)).toEqual([
      ["2026-10-25", "2026-10-25T23:00:00.000Z", "2026-10-27T00:00:00.000Z"],
      ["2026-10-26", "2026-10-26T23:00:00.000Z", "2026-10-28T00:00:00.000Z"],
      ["2026-10-27", "2026-10-27T23:00:00.000Z", "2026-10-29T00:00:00.000Z"],
    ]);
  });
});

describe("range is half-open and judged on original times (Block 4)", () => {
  it("returns [] for a range entirely before the series", () => {
    expect(
      expand(
        series({ recurrence: weekly() }),
        [],
        range("2026-01-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z"),
      ),
    ).toEqual([]);
  });

  it("excludes an occurrence ending exactly at range.start and one starting exactly at range.end, and includes one starting exactly at range.start", () => {
    const s = series({ recurrence: weekly() });
    // 19 Oct ends 09:00Z; 26 Oct is 09:00Z-10:00Z; 2 Nov starts 09:00Z.
    expect(
      dates(
        expand(
          s,
          [],
          range("2026-10-19T09:00:00.000Z", "2026-11-02T09:00:00.000Z"),
        ),
      ),
    ).toEqual(["2026-10-26"]);
    expect(
      dates(
        expand(
          s,
          [],
          range("2026-10-26T09:00:00.000Z", "2026-10-26T09:00:00.001Z"),
        ),
      ),
    ).toEqual(["2026-10-26"]);
  });

  it("includes an occurrence whose original time is in range even when its override moves it outside", () => {
    const s = series({ recurrence: weekly() });
    const got = expand(
      s,
      [
        override("2026-11-02", {
          startsAt: at("2026-12-25T10:00:00.000Z"),
          endsAt: at("2026-12-25T11:00:00.000Z"),
        }),
      ],
      range("2026-11-01T00:00:00.000Z", "2026-11-08T00:00:00.000Z"),
    );
    expect(dates(got)).toEqual(["2026-11-02"]);
    expect(got[0]?.startsAt.toISOString()).toBe("2026-12-25T10:00:00.000Z");
  });

  it("excludes an occurrence whose original time is outside the range even when its override moves it inside", () => {
    const s = series({ recurrence: weekly() });
    const got = expand(
      s,
      [
        override("2026-11-09", {
          startsAt: at("2026-11-03T10:00:00.000Z"),
          endsAt: at("2026-11-03T11:00:00.000Z"),
        }),
      ],
      range("2026-11-01T00:00:00.000Z", "2026-11-08T00:00:00.000Z"),
    );
    expect(dates(got)).toEqual(["2026-11-02"]);
  });

  it("returns occurrences in ascending original start, even when an override reorders their times", () => {
    const s = series({ recurrence: weekly() });
    const got = expand(
      s,
      [
        override("2026-11-02", {
          startsAt: at("2026-11-20T10:00:00.000Z"),
          endsAt: at("2026-11-20T11:00:00.000Z"),
        }),
      ],
      range("2026-11-01T00:00:00.000Z", "2026-11-17T00:00:00.000Z"),
    );
    expect(dates(got)).toEqual(["2026-11-02", "2026-11-09", "2026-11-16"]);
  });
});

describe("overrides (Block 5)", () => {
  const s = series({ recurrence: weekly() });
  const nov = range("2026-11-01T00:00:00.000Z", "2026-11-10T00:00:00.000Z");

  it("replaces only the non-null fields and keeps the series value for every null one", () => {
    const got = expand(s, [override("2026-11-02", { title: "Swim" })], nov);
    expect(serialise(got)[0]).toStrictEqual({
      seriesId: "s1",
      occurrenceDate: "2026-11-02",
      title: "Swim",
      kindId: "k1",
      startsAt: "2026-11-02T09:00:00.000Z",
      endsAt: "2026-11-02T10:00:00.000Z",
      allDay: false,
      location: null,
      notes: null,
    });
  });

  it("applies every overridable field when all are non-null", () => {
    const got = expand(
      s,
      [
        override("2026-11-09", {
          title: "T",
          kindId: "k2",
          startsAt: at("2026-11-09T12:00:00.000Z"),
          endsAt: at("2026-11-10T00:00:00.000Z"),
          allDay: true,
          location: "Pool",
          notes: "towel",
        }),
      ],
      nov,
    );
    expect(serialise(got)[1]).toStrictEqual({
      seriesId: "s1",
      occurrenceDate: "2026-11-09",
      title: "T",
      kindId: "k2",
      startsAt: "2026-11-09T12:00:00.000Z",
      endsAt: "2026-11-10T00:00:00.000Z",
      allDay: true,
      location: "Pool",
      notes: "towel",
    });
  });

  it("lets the last of two overrides for the same date win", () => {
    const got = expand(
      s,
      [
        override("2026-11-02", { title: "First" }),
        override("2026-11-02", { title: "Second" }),
      ],
      nov,
    );
    expect(got.map((o) => o.title)).toEqual(["Second", "Gym"]);
  });

  it("lets a later non-cancelling override replace an earlier cancellation for the same date", () => {
    const got = expand(
      s,
      [
        override("2026-11-02", { cancelled: true }),
        override("2026-11-02", { title: "Back on" }),
      ],
      nov,
    );
    expect(got.map((o) => o.title)).toEqual(["Back on", "Gym"]);
  });

  it("ignores an override whose date matches no occurrence (a Tuesday of a Monday series)", () => {
    const got = expand(
      s,
      [override("2026-11-03", { title: "Nope", cancelled: true })],
      nov,
    );
    expect(serialise(got)).toStrictEqual(serialise(expand(s, [], nov)));
    expect(dates(got)).toEqual(["2026-11-02", "2026-11-09"]);
  });

  it("matches an override by the original date only, never by the overridden start", () => {
    const got = expand(
      s,
      [
        override("2026-11-02", {
          startsAt: at("2026-11-09T09:00:00.000Z"),
          endsAt: at("2026-11-09T10:00:00.000Z"),
        }),
        override("2026-11-09", { title: "Ninth" }),
      ],
      nov,
    );
    expect(got.map((o) => [o.occurrenceDate, o.title])).toEqual([
      ["2026-11-02", "Gym"],
      ["2026-11-09", "Ninth"],
    ]);
  });
});

describe("errors and purity (Block 6)", () => {
  it("throws a RangeError for an unknown time zone", () => {
    const s = series({ recurrence: weekly(null, "Not/AZone") });
    expect(() =>
      expand(
        s,
        [],
        range("2026-10-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"),
      ),
    ).toThrow(RangeError);
  });

  it("does not mutate the series, the overrides or the range", () => {
    const s = series({ recurrence: weekly("2026-12-31") });
    const os = [
      override("2026-10-19", { cancelled: true }),
      override("2026-11-02", {
        title: "Moved",
        startsAt: at("2026-11-02T10:00:00.000Z"),
        endsAt: at("2026-11-02T11:00:00.000Z"),
      }),
    ];
    const r = range("2026-10-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
    const before = structuredClone({ s, os, r });
    const got = expand(s, os, r);
    expect(got.length).toBeGreaterThan(0);
    expect({ s, os, r }).toStrictEqual(before);
  });
});

// --- CAL-120: the series' own zone, and an all-day series by its dates -----
//
// Contract Blocks 2-4 (story docs/backlog/stories/CAL-120.md). Every expected
// value below is written out from the Contract, not derived from the code.
// An occurrence placed by dates is all-day, carries `startDate`/`endDate`,
// and runs from UTC midnight of its start date to UTC midnight of the day
// after its end date.

/** Set the process zone for `fn`, then restore the zone NAME (never delete
 *  TZ: deleting leaves the last zone cached - eventForm.test.ts's inZone). */
function inZone<T>(tz: string, fn: () => T): T {
  const before =
    process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    process.env.TZ = before;
  }
}

function fixtureCase(name: string): FixtureCase {
  const c = cases.find((x) => x.name === name);
  if (c === undefined) throw new Error(`fixture case missing: ${name}`);
  return c;
}

const F1 =
  "CAL-120 AC-1 and AC-2: a weekly Monday 20:00 New York series (startTz) with recurrence.tz Tokyo keeps 20:00 New York across the end of US daylight time on 1 November 2026";
const F4 =
  "CAL-120 AC-3: a yearly all-day series dated 8 March 2026, stored at Havana's missing midnight, is 8 March in 2027 and 2028";
const F5 =
  "CAL-120 AC-3: the same dated series under instants and zones that name 7 March (Tokyo midnights read in Los Angeles) is still 8 March in 2027 and 2028";

const runCase = (c: FixtureCase) =>
  serialise(
    expand(
      parseSeries(c.series),
      c.overrides.map(parseOverride),
      parseRange(c.range),
    ),
  );

describe("CAL-120: the expanding host's zone is never read (AC-1 device in Tokyo, AC-3 whatever zone)", () => {
  it.each(["Asia/Tokyo", "America/Havana", "UTC"])(
    "with the process zone set to %s, fixture cases F1, F4 and F5 give exactly the fixture's expected occurrences",
    (zone) => {
      const [device, got] = inZone(zone, () => [
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        [F1, F4, F5].map((name) => runCase(fixtureCase(name))),
      ]);
      // The instrument first: the zone switch took effect.
      expect(device).toBe(zone);
      expect(got).toStrictEqual(
        [F1, F4, F5].map((name) => fixtureCase(name).expected),
      );
    },
  );
});

/** A dated weekly all-day series of Wednesday 4 November 2026, saved in Los
 *  Angeles (its instants are LA midnights, 08:00Z). */
const datedWeekly = (extra: Partial<Series> = {}): Series =>
  series({
    allDay: true,
    startsAt: at("2026-11-04T08:00:00.000Z"),
    endsAt: at("2026-11-05T08:00:00.000Z"),
    startDate: "2026-11-04",
    endDate: "2026-11-04",
    startTz: "America/Los_Angeles",
    recurrence: weekly(null, "America/Los_Angeles"),
    ...extra,
  });

/** The 11 November occurrence of datedWeekly, as expand must give it. */
const NOV_11 = {
  seriesId: "s1",
  occurrenceDate: "2026-11-11",
  title: "Gym",
  kindId: "k1",
  startsAt: "2026-11-11T00:00:00.000Z",
  endsAt: "2026-11-12T00:00:00.000Z",
  allDay: true,
  location: null,
  notes: null,
};
const NOV_11_RANGE = () =>
  range("2026-11-11T00:00:00.000Z", "2026-11-12T00:00:00.000Z");

describe("CAL-120: a zone the runtime does not know (Blocks 2 and 3, PO decision 3)", () => {
  it.each([
    ["recurrence.tz", { startTz: null, recurrence: weekly(null, "Not/AZone") }],
    [
      "startTz and recurrence.tz",
      { startTz: "Not/AZone", recurrence: weekly(null, "Not/AZone") },
    ],
  ] as const)(
    "a dated all-day series whose %s is not a zone expands without throwing, by its dates (no zone is looked up)",
    (_label, zones) => {
      const got = expand(datedWeekly(zones), [], NOV_11_RANGE());
      expect(serialise(got)).toStrictEqual([
        { ...NOV_11, startDate: "2026-11-11", endDate: "2026-11-11" },
      ]);
    },
  );

  it("a timed series whose startTz is not a zone throws RangeError, even with a valid recurrence.tz: no fall back", () => {
    const s = series({
      startTz: "Not/AZone",
      recurrence: weekly(null, LONDON),
    });
    expect(() =>
      expand(
        s,
        [],
        range("2026-10-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"),
      ),
    ).toThrow(RangeError);
  });
});

describe("CAL-120: which path a series takes (Block 2, first paragraph)", () => {
  // Havana daily all-day row of 6 March 2026, stored at Havana midnights
  // (05:00Z). With both dates it is placed at UTC midnights; with one date
  // missing, or allDay false, it is exactly the row with no dates at all.
  const havana = (extra: Partial<Series> = {}): Series =>
    series({
      allDay: true,
      startsAt: at("2026-03-06T05:00:00.000Z"),
      endsAt: at("2026-03-07T05:00:00.000Z"),
      recurrence: {
        freq: "daily",
        until: "2026-03-10",
        tz: "America/Havana",
      },
      ...extra,
    });
  const r = () => range("2026-03-01T00:00:00.000Z", "2026-04-01T00:00:00.000Z");

  it.each([
    ["endDate is null", { startDate: "2026-03-06", endDate: null }],
    ["startDate is absent", { endDate: "2026-03-06" }],
    [
      "allDay is false",
      { allDay: false, startDate: "2026-03-06", endDate: "2026-03-06" },
    ],
  ] as const)(
    "a series where %s is read as v1 read it (instant for instant the row without dates); with both dates and allDay it is not",
    (_label, partial) => {
      const base = havana(
        "allDay" in partial ? { allDay: partial.allDay } : {},
      );
      expect(serialise(expand(havana(partial), [], r()))).toStrictEqual(
        serialise(expand(base, [], r())),
      );
      // Control: the same row with both dates and allDay true takes the
      // dated path, so its 6 March occurrence starts at 00:00Z, not 05:00Z.
      const both = havana({ startDate: "2026-03-06", endDate: "2026-03-06" });
      expect(expand(both, [], r())[0]?.startsAt.toISOString()).toBe(
        "2026-03-06T00:00:00.000Z",
      );
    },
  );
});

describe("CAL-120: a dated all-day series is expanded by its dates (Block 2)", () => {
  it("occurrence 0 is startDate at UTC midnight, not the row's own instants (Havana 05:00Z)", () => {
    const s = series({
      allDay: true,
      startsAt: at("2026-03-06T05:00:00.000Z"),
      endsAt: at("2026-03-07T05:00:00.000Z"),
      startDate: "2026-03-06",
      endDate: "2026-03-06",
      startTz: "America/Havana",
      recurrence: { freq: "daily", until: null, tz: "America/Havana" },
    });
    const got = expand(
      s,
      [],
      range("2026-03-06T00:00:00.000Z", "2026-03-07T00:00:00.000Z"),
    );
    expect(serialise(got)).toStrictEqual([
      {
        seriesId: "s1",
        occurrenceDate: "2026-03-06",
        title: "Gym",
        kindId: "k1",
        startsAt: "2026-03-06T00:00:00.000Z",
        endsAt: "2026-03-07T00:00:00.000Z",
        allDay: true,
        location: null,
        notes: null,
        startDate: "2026-03-06",
        endDate: "2026-03-06",
      },
    ]);
  });

  it("a yearly series dated 29 February 2028 occurs on 29 February 2028 and 2032 only, over 2028 to 2033, though its instants read as 28 February in Los Angeles", () => {
    const s = series({
      allDay: true,
      startsAt: at("2028-02-28T15:00:00.000Z"),
      endsAt: at("2028-02-29T15:00:00.000Z"),
      startDate: "2028-02-29",
      endDate: "2028-02-29",
      startTz: "America/Los_Angeles",
      recurrence: { freq: "yearly", until: null, tz: "America/Los_Angeles" },
    });
    const got = expand(
      s,
      [],
      range("2028-01-01T00:00:00.000Z", "2033-01-01T00:00:00.000Z"),
    );
    expect(
      serialise(got).map((o) => [
        o.occurrenceDate,
        o.startDate,
        o.endDate,
        o.startsAt,
        o.endsAt,
      ]),
    ).toStrictEqual([
      [
        "2028-02-29",
        "2028-02-29",
        "2028-02-29",
        "2028-02-29T00:00:00.000Z",
        "2028-03-01T00:00:00.000Z",
      ],
      [
        "2032-02-29",
        "2032-02-29",
        "2032-02-29",
        "2032-02-29T00:00:00.000Z",
        "2032-03-01T00:00:00.000Z",
      ],
    ]);
  });

  it("a two-day yearly series dated 28 to 29 February 2028 is 28 February to 1 March in 2029: the span is a count of dates, never re-anchored on the end's month and day", () => {
    const s = series({
      allDay: true,
      startsAt: at("2028-02-28T00:00:00.000Z"),
      endsAt: at("2028-03-01T00:00:00.000Z"),
      startDate: "2028-02-28",
      endDate: "2028-02-29",
      startTz: "UTC",
      recurrence: { freq: "yearly", until: null, tz: "UTC" },
    });
    const got = expand(
      s,
      [],
      range("2029-01-01T00:00:00.000Z", "2030-01-01T00:00:00.000Z"),
    );
    expect(serialise(got)).toStrictEqual([
      {
        seriesId: "s1",
        occurrenceDate: "2029-02-28",
        title: "Gym",
        kindId: "k1",
        startsAt: "2029-02-28T00:00:00.000Z",
        endsAt: "2029-03-02T00:00:00.000Z",
        allDay: true,
        location: null,
        notes: null,
        startDate: "2029-02-28",
        endDate: "2029-03-01",
      },
    ]);
  });

  it("until is inclusive on the occurrence's date: a daily series dated 4 November, until 6 November, gives 4, 5 and 6 November", () => {
    const s = datedWeekly({
      recurrence: {
        freq: "daily",
        until: "2026-11-06",
        tz: "America/Los_Angeles",
      },
    });
    const got = expand(
      s,
      [],
      range("2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"),
    );
    expect(
      serialise(got).map((o) => [o.occurrenceDate, o.startDate, o.endDate]),
    ).toStrictEqual([
      ["2026-11-04", "2026-11-04", "2026-11-04"],
      ["2026-11-05", "2026-11-05", "2026-11-05"],
      ["2026-11-06", "2026-11-06", "2026-11-06"],
    ]);
  });

  it("the range is half-open on the UTC midnights: over [5 Nov 00:00Z, 6 Nov 00:00Z) a daily dated series (stored at Tokyo midnights) gives 5 November alone", () => {
    const s = series({
      allDay: true,
      startsAt: at("2026-11-03T15:00:00.000Z"),
      endsAt: at("2026-11-04T15:00:00.000Z"),
      startDate: "2026-11-04",
      endDate: "2026-11-04",
      startTz: "Asia/Tokyo",
      recurrence: { freq: "daily", until: null, tz: "Asia/Tokyo" },
    });
    const got = expand(
      s,
      [],
      range("2026-11-05T00:00:00.000Z", "2026-11-06T00:00:00.000Z"),
    );
    expect(
      serialise(got).map((o) => [o.occurrenceDate, o.startsAt, o.endsAt]),
    ).toStrictEqual([
      ["2026-11-05", "2026-11-05T00:00:00.000Z", "2026-11-06T00:00:00.000Z"],
    ]);
  });
});

describe("CAL-120: overrides (Block 4)", () => {
  it("rule 1: an override with dates places the occurrence by them (endDate null means one day) and keeps the original occurrenceDate", () => {
    const got = expand(
      datedWeekly(),
      [override("2026-11-11", { startDate: "2026-11-12", endDate: null })],
      NOV_11_RANGE(),
    );
    expect(serialise(got)).toStrictEqual([
      {
        ...NOV_11,
        startsAt: "2026-11-12T00:00:00.000Z",
        endsAt: "2026-11-13T00:00:00.000Z",
        startDate: "2026-11-12",
        endDate: "2026-11-12",
      },
    ]);
  });

  it("rule 1: an override's endDate is the inclusive last day (12 to 13 November ends at 14 November 00:00Z)", () => {
    const got = expand(
      datedWeekly(),
      [
        override("2026-11-11", {
          startDate: "2026-11-12",
          endDate: "2026-11-13",
        }),
      ],
      NOV_11_RANGE(),
    );
    expect(serialise(got)).toStrictEqual([
      {
        ...NOV_11,
        startsAt: "2026-11-12T00:00:00.000Z",
        endsAt: "2026-11-14T00:00:00.000Z",
        startDate: "2026-11-12",
        endDate: "2026-11-13",
      },
    ]);
  });

  it("rule 1 on the timed path: a timed London occurrence made all day with dates is placed by them", () => {
    const got = expand(
      series({ recurrence: weekly() }),
      [
        override("2026-10-19", {
          allDay: true,
          startDate: "2026-10-20",
          endDate: null,
        }),
      ],
      range("2026-10-19T00:00:00.000Z", "2026-10-20T00:00:00.000Z"),
    );
    expect(serialise(got)).toStrictEqual([
      {
        seriesId: "s1",
        occurrenceDate: "2026-10-19",
        title: "Gym",
        kindId: "k1",
        startsAt: "2026-10-20T00:00:00.000Z",
        endsAt: "2026-10-21T00:00:00.000Z",
        allDay: true,
        location: null,
        notes: null,
        startDate: "2026-10-20",
        endDate: "2026-10-20",
      },
    ]);
  });

  it("rule 2: dates on an override whose resulting allDay is false are not read: a timed occurrence keeps its instants and has no date keys", () => {
    const got = expand(
      series({ recurrence: weekly() }),
      [override("2026-10-19", { startDate: "2026-10-20", endDate: null })],
      range("2026-10-19T00:00:00.000Z", "2026-10-20T00:00:00.000Z"),
    );
    expect(serialise(got)).toStrictEqual([
      {
        seriesId: "s1",
        occurrenceDate: "2026-10-19",
        title: "Gym",
        kindId: "k1",
        startsAt: "2026-10-19T08:00:00.000Z",
        endsAt: "2026-10-19T09:00:00.000Z",
        allDay: false,
        location: null,
        notes: null,
      },
    ]);
  });

  it("rule 2: an override that sets an instant and no dates gives an occurrence with that instant, the generated other one, and no date keys", () => {
    const got = expand(
      datedWeekly(),
      [
        override("2026-11-11", {
          startsAt: at("2026-11-11T10:00:00.000Z"),
        }),
      ],
      NOV_11_RANGE(),
    );
    expect(serialise(got)).toStrictEqual([
      { ...NOV_11, startsAt: "2026-11-11T10:00:00.000Z" },
    ]);
  });

  it("rule 2: an override with allDay false gives the generated instants, allDay false and no date keys", () => {
    const got = expand(
      datedWeekly(),
      [override("2026-11-11", { allDay: false })],
      NOV_11_RANGE(),
    );
    expect(serialise(got)).toStrictEqual([{ ...NOV_11, allDay: false }]);
  });

  it("rule 2: an override that sets only a title keeps the generated dates and both date keys", () => {
    const got = expand(
      datedWeekly(),
      [override("2026-11-11", { title: "Moved" })],
      NOV_11_RANGE(),
    );
    expect(serialise(got)).toStrictEqual([
      {
        ...NOV_11,
        title: "Moved",
        startDate: "2026-11-11",
        endDate: "2026-11-11",
      },
    ]);
  });
});

/** F6's series: three-day weekly all-day, dated 30 October to 1 November
 *  2026, saved in New York (its instants are New York midnights). */
const threeDayWeekly = (): Series =>
  series({
    title: "T",
    allDay: true,
    startsAt: at("2026-10-30T04:00:00.000Z"),
    endsAt: at("2026-11-02T05:00:00.000Z"),
    startDate: "2026-10-30",
    endDate: "2026-11-01",
    startTz: "America/New_York",
    recurrence: weekly(null, "America/New_York"),
  });

/** The 6 November occurrence of threeDayWeekly, as expand gives it with no
 *  override (F6's second row): 6 to 8 November. */
const NOV_6 = {
  seriesId: "s1",
  occurrenceDate: "2026-11-06",
  title: "T",
  kindId: "k1",
  startsAt: "2026-11-06T00:00:00.000Z",
  endsAt: "2026-11-09T00:00:00.000Z",
  allDay: true,
  location: null,
  notes: null,
  startDate: "2026-11-06",
  endDate: "2026-11-08",
};
const NOV_6_RANGE = () =>
  range("2026-11-06T00:00:00.000Z", "2026-11-13T00:00:00.000Z");

/** A start-only override of the 6 November occurrence, as the server trigger
 *  (and the outbox, Block 10) leaves it: startsAt at Chicago's local midnight
 *  of `date` (CST, UTC-6, after 1 November), startDate `date`, no end. */
const startOnly = (date: string) =>
  override("2026-11-06", {
    startsAt: at(`${date}T06:00:00.000Z`),
    endsAt: null,
    startDate: date,
    endDate: null,
  });

describe("CAL-120 R-4: a start-only override of a dated multi-day occurrence keeps its generated last date (Block 4 rule 1, amended)", () => {
  it("the 6 November occurrence of the three-day series dated 30 October to 1 November, moved to start 7 November (startsAt Chicago midnight, endsAt null, startDate 2026-11-07, endDate null), is 7 to 8 November, not 7 November alone", () => {
    const got = expand(
      threeDayWeekly(),
      [startOnly("2026-11-07")],
      NOV_6_RANGE(),
    );
    expect(serialise(got)).toStrictEqual([
      {
        ...NOV_6,
        startsAt: "2026-11-07T00:00:00.000Z",
        endsAt: "2026-11-09T00:00:00.000Z",
        startDate: "2026-11-07",
        endDate: "2026-11-08",
      },
    ]);
  });

  it("moved earlier, to start 5 November with endDate null, the same occurrence is 5 to 8 November: the end stays the generated last date, it does not travel with the start", () => {
    const got = expand(
      threeDayWeekly(),
      [startOnly("2026-11-05")],
      NOV_6_RANGE(),
    );
    expect(serialise(got)).toStrictEqual([
      {
        ...NOV_6,
        startsAt: "2026-11-05T00:00:00.000Z",
        endsAt: "2026-11-09T00:00:00.000Z",
        startDate: "2026-11-05",
        endDate: "2026-11-08",
      },
    ]);
  });

  it("moved past its generated last date, to start 10 November with endDate null, it is 10 November alone: the end is never before the start", () => {
    const got = expand(
      threeDayWeekly(),
      [startOnly("2026-11-10")],
      NOV_6_RANGE(),
    );
    expect(serialise(got)).toStrictEqual([
      {
        ...NOV_6,
        startsAt: "2026-11-10T00:00:00.000Z",
        endsAt: "2026-11-11T00:00:00.000Z",
        startDate: "2026-11-10",
        endDate: "2026-11-10",
      },
    ]);
  });
});

/** threeDayWeekly as a cached row before a pull: no startDate/endDate keys
 *  (enqueueInsert writes none), so it takes Block 3 on New York's clock. */
const undatedThreeDayWeekly = (): Series => {
  const { startDate: _s, endDate: _e, ...rest } = threeDayWeekly();
  return rest;
};

/** Its 6 November occurrence read by its instants (Block 3, whole-day
 *  reading): New York midnight 6 November (EST, 05:00Z) to New York midnight
 *  9 November (05:00Z), the row's 30 Oct 00:00 to 2 Nov 00:00 on that clock.
 *  No date keys. Measured on expand with no override, 2026-12-07 (R-6):
 *  rule 2 keeps this generated end when an override sets only startsAt. */
const NOV_6_UNDATED = {
  seriesId: "s1",
  occurrenceDate: "2026-11-06",
  title: "T",
  kindId: "k1",
  startsAt: "2026-11-06T05:00:00.000Z",
  endsAt: "2026-11-09T05:00:00.000Z",
  allDay: true,
  location: null,
  notes: null,
};

describe("CAL-120 R-6: a start-only override of a not-yet-dated all-day series is read by its instants (Block 4 rule 1, amended)", () => {
  it("the 6 November occurrence of the three-day series cached without dates, moved to start 7 November (startsAt Chicago midnight, endsAt null, startDate 2026-11-07, endDate null), keeps its generated end (9 November 05:00Z) and has no date keys, not 7 November alone", () => {
    const got = expand(
      undatedThreeDayWeekly(),
      [startOnly("2026-11-07")],
      NOV_6_RANGE(),
    );
    expect(serialise(got)).toStrictEqual([
      { ...NOV_6_UNDATED, startsAt: "2026-11-07T06:00:00.000Z" },
    ]);
  });

  it("the same, with the series' date keys present as null rather than absent (null and absent mean none, Block 1): read by its instants, no date keys", () => {
    const got = expand(
      { ...threeDayWeekly(), startDate: null, endDate: null },
      [startOnly("2026-11-07")],
      NOV_6_RANGE(),
    );
    expect(serialise(got)).toStrictEqual([
      { ...NOV_6_UNDATED, startsAt: "2026-11-07T06:00:00.000Z" },
    ]);
  });

  it("R-7: the same not-yet-dated series, its 6 November occurrence given both override dates (startDate 2026-11-07, endDate 2026-11-09, instants at Chicago midnight), is placed by those dates under rule 1: 7 to 9 November at UTC midnights with both date keys, not read by its instants", () => {
    const got = expand(
      undatedThreeDayWeekly(),
      [
        override("2026-11-06", {
          startsAt: at("2026-11-07T06:00:00.000Z"),
          endsAt: at("2026-11-10T06:00:00.000Z"),
          startDate: "2026-11-07",
          endDate: "2026-11-09",
        }),
      ],
      NOV_6_RANGE(),
    );
    expect(serialise(got)).toStrictEqual([
      {
        ...NOV_6_UNDATED,
        startsAt: "2026-11-07T00:00:00.000Z",
        endsAt: "2026-11-10T00:00:00.000Z",
        startDate: "2026-11-07",
        endDate: "2026-11-09",
      },
    ]);
  });
});

// CAL-121 Contract, Block 1. MECHANICAL: `isDated` is the one definition of
// "an all-day row read by its dates" - true exactly when allDay is true and
// both dates are strings. It does not validate the strings.
describe("CAL-121: isDated(row) - an all-day row with both dates (Block 1)", () => {
  it("an all-day row with two date strings is dated", () => {
    expect(
      isDated({ allDay: true, startDate: "2026-12-03", endDate: "2026-12-05" }),
    ).toBe(true);
  });

  it("the strings are not validated: two strings that are not dates still count", () => {
    expect(isDated({ allDay: true, startDate: "", endDate: "x" })).toBe(true);
  });

  it("a timed row with two date strings is not dated", () => {
    expect(
      isDated({
        allDay: false,
        startDate: "2026-12-03",
        endDate: "2026-12-03",
      }),
    ).toBe(false);
  });

  it.each([
    ["startDate null", { startDate: null, endDate: "2026-12-03" }],
    ["endDate null", { startDate: "2026-12-03", endDate: null }],
    ["both null", { startDate: null, endDate: null }],
    ["startDate absent", { endDate: "2026-12-03" }],
    ["endDate absent", { startDate: "2026-12-03" }],
    ["both absent", {}],
  ])("an all-day row with %s is not dated", (_label, dates) => {
    expect(isDated({ allDay: true, ...dates })).toBe(false);
  });
});

// --- CAL-127: every N days, weeks, months or years -------------------------
//
// Contract Blocks 1-6 (story docs/backlog/stories/CAL-127.md). Every expected
// value is read out of the Contract (computed by hand from the published
// offsets of London and New York), or, where the Contract states only the
// rule, written out in UTC so no offset has to be derived. Nothing reads the
// host zone.

// Block 1: `Freq` gains "monthly" and `Recurrence` gains an optional
// `interval`. Both are pinned at compile time: this line and the object
// literal in `rule` below.
const MONTHLY: Freq = "monthly";
const NEW_YORK = "America/New_York";

function rule(
  freq: Freq,
  interval?: number,
  opts: { until?: string | null; tz?: string } = {},
): Recurrence {
  const until = opts.until ?? null;
  const tz = opts.tz ?? LONDON;
  // "No interval" omits the key, never sets it to undefined (Block 6).
  return interval === undefined
    ? { freq, until, tz }
    : { freq, interval, until, tz };
}

function timed(startsAt: string, endsAt: string, recurrence: Recurrence) {
  const s: Series = {
    id: "s1",
    title: "T",
    kindId: "k1",
    startsAt: at(startsAt),
    endsAt: at(endsAt),
    allDay: false,
    location: null,
    notes: null,
    recurrence,
  };
  return s;
}

/** A dated all-day series (CAL-120): its instants are never read. */
function datedSeries(
  startDate: string,
  endDate: string,
  recurrence: Recurrence,
) {
  const s: Series = {
    id: "s1",
    title: "T",
    kindId: "k1",
    startsAt: at(`${startDate}T05:00:00.000Z`),
    endsAt: at(`${endDate}T05:00:00.000Z`),
    allDay: true,
    location: null,
    notes: null,
    recurrence,
    startDate,
    endDate,
  };
  return s;
}

/** The wire form of a timed occurrence of `timed(...)`. */
function timedAt(
  occurrenceDate: string,
  startsAt: string,
  endsAt: string,
  title = "T",
): Wire<Occurrence> {
  return {
    seriesId: "s1",
    occurrenceDate,
    title,
    kindId: "k1",
    startsAt,
    endsAt,
    allDay: false,
    location: null,
    notes: null,
  };
}

/** The wire form of an occurrence placed by dates: UTC midnight of its first
 *  date to UTC midnight of the day after its last (CAL-120). */
function datedAt(startDate: string, endDate: string): Wire<Occurrence> {
  const next = new Date(Date.parse(`${endDate}T00:00:00.000Z`) + 86_400_000);
  return {
    seriesId: "s1",
    occurrenceDate: startDate,
    title: "T",
    kindId: "k1",
    startsAt: `${startDate}T00:00:00.000Z`,
    endsAt: next.toISOString(),
    allDay: true,
    location: null,
    notes: null,
    startDate,
    endDate,
  };
}

const run = (s: Series, r: Range, os: Override[] = []) =>
  serialise(expand(s, os, r));

describe("CAL-127: the interval counts whole units from the series start (Block 2, AC-1)", () => {
  it("a daily interval 2 series started 10 November, over a range opening on the off day 11 November, gives 12, 14 and 16 November: counted from the start, never from the range", () => {
    const s = timed(
      "2026-11-10T09:00:00.000Z",
      "2026-11-10T09:15:00.000Z",
      rule("daily", 2),
    );
    expect(
      run(s, range("2026-11-11T00:00:00.000Z", "2026-11-17T00:00:00.000Z")),
    ).toStrictEqual([
      timedAt(
        "2026-11-12",
        "2026-11-12T09:00:00.000Z",
        "2026-11-12T09:15:00.000Z",
      ),
      timedAt(
        "2026-11-14",
        "2026-11-14T09:00:00.000Z",
        "2026-11-14T09:15:00.000Z",
      ),
      timedAt(
        "2026-11-16",
        "2026-11-16T09:00:00.000Z",
        "2026-11-16T09:15:00.000Z",
      ),
    ]);
  });

  it("a weekly interval 3 series started Monday 12 October, over a range opening 3 November, gives 23 November and 14 December: every 21 days from the start, not from the range", () => {
    const s = timed(
      "2026-10-12T08:00:00.000Z",
      "2026-10-12T09:00:00.000Z",
      rule("weekly", 3),
    );
    expect(
      run(s, range("2026-11-03T00:00:00.000Z", "2027-01-01T00:00:00.000Z")),
    ).toStrictEqual([
      timedAt(
        "2026-11-23",
        "2026-11-23T09:00:00.000Z",
        "2026-11-23T10:00:00.000Z",
      ),
      timedAt(
        "2026-12-14",
        "2026-12-14T09:00:00.000Z",
        "2026-12-14T10:00:00.000Z",
      ),
    ]);
  });

  it("a dated all-day daily series with interval 3 (dated 1 November 2026) gives 1, 4, 7 and 10 November and no day between", () => {
    const s = datedSeries("2026-11-01", "2026-11-01", rule("daily", 3));
    expect(
      run(s, range("2026-11-01T00:00:00.000Z", "2026-11-11T00:00:00.000Z")),
    ).toStrictEqual([
      datedAt("2026-11-01", "2026-11-01"),
      datedAt("2026-11-04", "2026-11-04"),
      datedAt("2026-11-07", "2026-11-07"),
      datedAt("2026-11-10", "2026-11-10"),
    ]);
  });

  it("interval 99 is accepted: a daily UTC series gives its start and the day 99 days later, and nothing between", () => {
    const s = timed(
      "2026-01-01T12:00:00.000Z",
      "2026-01-01T13:00:00.000Z",
      rule("daily", 99, { tz: "UTC" }),
    );
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2026-05-01T00:00:00.000Z")),
    ).toStrictEqual([
      timedAt(
        "2026-01-01",
        "2026-01-01T12:00:00.000Z",
        "2026-01-01T13:00:00.000Z",
      ),
      timedAt(
        "2026-04-10",
        "2026-04-10T12:00:00.000Z",
        "2026-04-10T13:00:00.000Z",
      ),
    ]);
  });
});

describe("CAL-127: an interval that is not a whole number from 1 to 99 throws a RangeError (Block 2, PO decision 2)", () => {
  const bad: [string, number][] = [
    ["0", 0],
    ["-1", -1],
    ["100", 100],
    ["1.5", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ['the string "2"', "2" as unknown as number],
  ];

  it.each(bad)(
    "interval %s on a timed daily series throws RangeError",
    (_label, interval) => {
      const s = timed(
        "2026-11-10T09:00:00.000Z",
        "2026-11-10T09:15:00.000Z",
        rule("daily", interval),
      );
      expect(() =>
        expand(
          s,
          [],
          range("2026-11-10T00:00:00.000Z", "2026-11-17T00:00:00.000Z"),
        ),
      ).toThrow(RangeError);
    },
  );

  it.each(bad)(
    "interval %s throws before generating anything: over a range wholly before the series too",
    (_label, interval) => {
      const s = timed(
        "2026-11-10T09:00:00.000Z",
        "2026-11-10T09:15:00.000Z",
        rule("weekly", interval),
      );
      expect(() =>
        expand(
          s,
          [],
          range("2025-01-01T00:00:00.000Z", "2025-02-01T00:00:00.000Z"),
        ),
      ).toThrow(RangeError);
    },
  );

  it.each(bad)(
    "interval %s on a dated all-day monthly series throws RangeError",
    (_label, interval) => {
      const s = datedSeries(
        "2026-01-15",
        "2026-01-15",
        rule(MONTHLY, interval),
      );
      expect(() =>
        expand(
          s,
          [],
          range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
        ),
      ).toThrow(RangeError);
    },
  );

  it("interval 1 and interval 99 do not throw", () => {
    for (const interval of [1, 99]) {
      const s = timed(
        "2026-11-10T09:00:00.000Z",
        "2026-11-10T09:15:00.000Z",
        rule("daily", interval),
      );
      expect(() =>
        expand(
          s,
          [],
          range("2026-11-10T00:00:00.000Z", "2026-11-17T00:00:00.000Z"),
        ),
      ).not.toThrow();
    }
  });
});

describe("CAL-127: a monthly series is the start's day of the month, and a month without that day has no occurrence (Block 3, AC-2, AC-3)", () => {
  it("AC-3: a series on 31 January 2026 has occurrences in 2026 on exactly the seven 31sts - never a 28th, 29th or 30th, never carried into the next month", () => {
    const s = timed(
      "2026-01-31T09:00:00.000Z",
      "2026-01-31T10:00:00.000Z",
      rule(MONTHLY),
    );
    const got = expand(
      s,
      [],
      range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
    );
    expect(dates(got)).toStrictEqual([
      "2026-01-31",
      "2026-03-31",
      "2026-05-31",
      "2026-07-31",
      "2026-08-31",
      "2026-10-31",
      "2026-12-31",
    ]);
    expect(starts(got)).toStrictEqual([
      "2026-01-31T09:00:00.000Z",
      "2026-03-31T08:00:00.000Z",
      "2026-05-31T08:00:00.000Z",
      "2026-07-31T08:00:00.000Z",
      "2026-08-31T08:00:00.000Z",
      "2026-10-31T09:00:00.000Z",
      "2026-12-31T09:00:00.000Z",
    ]);
  });

  it("the 31 January 2026 series with interval 2 over January 2026 to February 2027 is January, March, May, July 2026 and January 2027: September and November are skipped, not replaced, and the step is not re-anchored", () => {
    const s = timed(
      "2026-01-31T09:00:00.000Z",
      "2026-01-31T10:00:00.000Z",
      rule(MONTHLY, 2),
    );
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2027-03-01T00:00:00.000Z")),
    ).toStrictEqual([
      timedAt(
        "2026-01-31",
        "2026-01-31T09:00:00.000Z",
        "2026-01-31T10:00:00.000Z",
      ),
      timedAt(
        "2026-03-31",
        "2026-03-31T08:00:00.000Z",
        "2026-03-31T09:00:00.000Z",
      ),
      timedAt(
        "2026-05-31",
        "2026-05-31T08:00:00.000Z",
        "2026-05-31T09:00:00.000Z",
      ),
      timedAt(
        "2026-07-31",
        "2026-07-31T08:00:00.000Z",
        "2026-07-31T09:00:00.000Z",
      ),
      timedAt(
        "2027-01-31",
        "2027-01-31T09:00:00.000Z",
        "2027-01-31T10:00:00.000Z",
      ),
    ]);
  });

  it("a UTC series on the 30th (30 January 2026) has no February occurrence: 30 January, 30 March, 30 April", () => {
    const s = timed(
      "2026-01-30T12:00:00.000Z",
      "2026-01-30T13:00:00.000Z",
      rule(MONTHLY, undefined, { tz: "UTC" }),
    );
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2026-05-01T00:00:00.000Z")),
    ).toStrictEqual([
      timedAt(
        "2026-01-30",
        "2026-01-30T12:00:00.000Z",
        "2026-01-30T13:00:00.000Z",
      ),
      timedAt(
        "2026-03-30",
        "2026-03-30T12:00:00.000Z",
        "2026-03-30T13:00:00.000Z",
      ),
      timedAt(
        "2026-04-30",
        "2026-04-30T12:00:00.000Z",
        "2026-04-30T13:00:00.000Z",
      ),
    ]);
  });

  it("a UTC series on the 29th skips February in a common year (29 January 2027: January, March) and keeps it in a leap year (29 January 2028: January, 29 February, March)", () => {
    const common = timed(
      "2027-01-29T12:00:00.000Z",
      "2027-01-29T13:00:00.000Z",
      rule(MONTHLY, undefined, { tz: "UTC" }),
    );
    const leap = timed(
      "2028-01-29T12:00:00.000Z",
      "2028-01-29T13:00:00.000Z",
      rule(MONTHLY, undefined, { tz: "UTC" }),
    );
    expect(
      dates(
        expand(
          common,
          [],
          range("2027-01-01T00:00:00.000Z", "2027-04-01T00:00:00.000Z"),
        ),
      ),
    ).toStrictEqual(["2027-01-29", "2027-03-29"]);
    expect(
      dates(
        expand(
          leap,
          [],
          range("2028-01-01T00:00:00.000Z", "2028-04-01T00:00:00.000Z"),
        ),
      ),
    ).toStrictEqual(["2028-01-29", "2028-02-29", "2028-03-29"]);
  });

  it("the day is read in the series' own zone: stored 1 February 04:30Z, New York, it is a day-31 series (23:30 on 31 January) with occurrences 31 January and 31 March only, over January to April 2026", () => {
    const s = timed(
      "2026-02-01T04:30:00.000Z",
      "2026-02-01T05:30:00.000Z",
      rule(MONTHLY, undefined, { tz: NEW_YORK }),
    );
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2026-05-01T00:00:00.000Z")),
    ).toStrictEqual([
      timedAt(
        "2026-01-31",
        "2026-02-01T04:30:00.000Z",
        "2026-02-01T05:30:00.000Z",
      ),
      timedAt(
        "2026-03-31",
        "2026-04-01T03:30:00.000Z",
        "2026-04-01T04:30:00.000Z",
      ),
    ]);
  });

  it("a yearly series on 29 February 2028 with interval 3 occurs in 2028, 2040 and 2052 and in no year between: the step is counted from the start", () => {
    const s = timed(
      "2028-02-29T12:00:00.000Z",
      "2028-02-29T13:00:00.000Z",
      rule("yearly", 3, { tz: "UTC" }),
    );
    expect(
      dates(
        expand(
          s,
          [],
          range("2028-01-01T00:00:00.000Z", "2053-01-01T00:00:00.000Z"),
        ),
      ),
    ).toStrictEqual(["2028-02-29", "2040-02-29", "2052-02-29"]);
  });

  it("a dated three-day monthly series (30 January to 1 February 2026) keeps its length - 30 March to 1 April, 30 April to 2 May - and February, which has no 30th, is skipped", () => {
    const s = datedSeries("2026-01-30", "2026-02-01", rule(MONTHLY));
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2026-05-01T00:00:00.000Z")),
    ).toStrictEqual([
      datedAt("2026-01-30", "2026-02-01"),
      datedAt("2026-03-30", "2026-04-01"),
      datedAt("2026-04-30", "2026-05-02"),
    ]);
  });

  it("until is inclusive on occurrenceDate: the 31st series until 31 July gives January, March, May and July; until 30 July drops July", () => {
    const r = range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z");
    const on = timed(
      "2026-01-31T09:00:00.000Z",
      "2026-01-31T10:00:00.000Z",
      rule(MONTHLY, undefined, { until: "2026-07-31" }),
    );
    const before = timed(
      "2026-01-31T09:00:00.000Z",
      "2026-01-31T10:00:00.000Z",
      rule(MONTHLY, undefined, { until: "2026-07-30" }),
    );
    expect(dates(expand(on, [], r))).toStrictEqual([
      "2026-01-31",
      "2026-03-31",
      "2026-05-31",
      "2026-07-31",
    ]);
    expect(dates(expand(before, [], r))).toStrictEqual([
      "2026-01-31",
      "2026-03-31",
      "2026-05-31",
    ]);
  });

  it("the search ends at the range and at until, not at finding a date: a range holding only skipped months, and an until inside one, both give [] and return", () => {
    const s = (until: string | null, interval?: number) =>
      timed(
        "2026-01-31T09:00:00.000Z",
        "2026-01-31T10:00:00.000Z",
        rule(MONTHLY, interval, { until }),
      );
    // February only: no 31st.
    expect(
      run(
        s(null),
        range("2026-02-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z"),
      ),
    ).toStrictEqual([]);
    // Interval 2: September and November are the candidates, both skipped.
    expect(
      run(
        s(null, 2),
        range("2026-09-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"),
      ),
    ).toStrictEqual([]);
    // until in February, range open far beyond it.
    expect(
      run(
        s("2026-02-15"),
        range("2026-02-01T00:00:00.000Z", "2030-01-01T00:00:00.000Z"),
      ),
    ).toStrictEqual([]);
  });
});

describe("CAL-127: a monthly series keeps its wall time across a clock change (Block 4, AC-6)", () => {
  it("the 15th-of-the-month London series is 09:00 local in every month of 2026: 09:00Z on GMT, 08:00Z on BST", () => {
    const s = timed(
      "2026-01-15T09:00:00.000Z",
      "2026-01-15T10:00:00.000Z",
      rule(MONTHLY, 1),
    );
    expect(
      starts(
        expand(
          s,
          [],
          range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
        ),
      ),
    ).toStrictEqual([
      "2026-01-15T09:00:00.000Z",
      "2026-02-15T09:00:00.000Z",
      "2026-03-15T09:00:00.000Z",
      "2026-04-15T08:00:00.000Z",
      "2026-05-15T08:00:00.000Z",
      "2026-06-15T08:00:00.000Z",
      "2026-07-15T08:00:00.000Z",
      "2026-08-15T08:00:00.000Z",
      "2026-09-15T08:00:00.000Z",
      "2026-10-15T08:00:00.000Z",
      "2026-11-15T09:00:00.000Z",
      "2026-12-15T09:00:00.000Z",
    ]);
  });

  it("the gap rule of CAL-079: a New York series on day 8 at 02:30-03:00 is 07:30Z-08:00Z on 8 March 2026 (02:30 does not exist), still 30 minutes long, and back to 06:30Z on 8 April", () => {
    const s = timed(
      "2026-01-08T07:30:00.000Z",
      "2026-01-08T08:00:00.000Z",
      rule(MONTHLY, undefined, { tz: NEW_YORK }),
    );
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2026-05-01T00:00:00.000Z")),
    ).toStrictEqual([
      timedAt(
        "2026-01-08",
        "2026-01-08T07:30:00.000Z",
        "2026-01-08T08:00:00.000Z",
      ),
      timedAt(
        "2026-02-08",
        "2026-02-08T07:30:00.000Z",
        "2026-02-08T08:00:00.000Z",
      ),
      timedAt(
        "2026-03-08",
        "2026-03-08T07:30:00.000Z",
        "2026-03-08T08:00:00.000Z",
      ),
      timedAt(
        "2026-04-08",
        "2026-04-08T06:30:00.000Z",
        "2026-04-08T07:00:00.000Z",
      ),
    ]);
  });
});

describe("CAL-127: a rule with no interval key behaves as interval 1 (Block 2, AC-4)", () => {
  // These compare the expander with itself and pass on arrival for every
  // frequency today's code reads (DV-2 earns them in GATES). The AC-4
  // fixture case is the value-level pin.
  it.each<[string, Series, Range]>([
    [
      "daily",
      timed(
        "2026-11-10T09:00:00.000Z",
        "2026-11-10T09:15:00.000Z",
        rule("daily"),
      ),
      range("2026-11-10T00:00:00.000Z", "2026-11-20T00:00:00.000Z"),
    ],
    [
      "weekly",
      timed(
        "2026-10-12T08:00:00.000Z",
        "2026-10-12T09:00:00.000Z",
        rule("weekly"),
      ),
      range("2026-10-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
    ],
    [
      "monthly",
      timed(
        "2026-01-31T09:00:00.000Z",
        "2026-01-31T10:00:00.000Z",
        rule(MONTHLY),
      ),
      range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
    ],
    [
      "yearly",
      timed(
        "2028-02-29T12:00:00.000Z",
        "2028-02-29T13:00:00.000Z",
        rule("yearly", undefined, { tz: "UTC" }),
      ),
      range("2028-01-01T00:00:00.000Z", "2037-01-01T00:00:00.000Z"),
    ],
    [
      "dated all-day weekly",
      datedSeries("2026-10-30", "2026-11-01", rule("weekly")),
      range("2026-10-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
    ],
  ])(
    "a %s rule with no interval key expands exactly as the same rule with interval 1, and to more than one occurrence",
    (_label, absent, r) => {
      const one: Series = {
        ...absent,
        recurrence: rule(absent.recurrence.freq, 1, absent.recurrence),
      };
      expect("interval" in absent.recurrence).toBe(false);
      const got = run(absent, r);
      expect(got.length).toBeGreaterThan(1);
      expect(got).toStrictEqual(run(one, r));
    },
  );
});

describe("CAL-127: a range ten years on gives what expanding from the start gives (Block 5, AC-5)", () => {
  /** expand from the series start to far.end, then drop every occurrence
   *  whose end is not after far.start (Block 5, "Same occurrences"). */
  const fromStart = (s: Series, far: Range) =>
    run(s, { start: s.startsAt, end: far.end }).filter(
      (o) => Date.parse(o.endsAt) > far.start.getTime(),
    );

  // [label, series, far range, how many occurrences far must hold]
  const property: [string, Series, Range, number | "some"][] = [
    [
      "daily, no interval (New York)",
      timed(
        "2026-01-15T15:00:00.000Z",
        "2026-01-15T16:00:00.000Z",
        rule("daily", undefined, { tz: NEW_YORK }),
      ),
      range("2036-01-01T00:00:00.000Z", "2036-02-01T00:00:00.000Z"),
      31,
    ],
    [
      "daily, interval 2 (New York)",
      timed(
        "2026-01-15T15:00:00.000Z",
        "2026-01-15T16:00:00.000Z",
        rule("daily", 2, { tz: NEW_YORK }),
      ),
      range("2036-01-10T00:00:00.000Z", "2036-01-17T00:00:00.000Z"),
      3,
    ],
    [
      "weekly, interval 3 (London)",
      timed(
        "2026-10-12T08:00:00.000Z",
        "2026-10-12T09:00:00.000Z",
        rule("weekly", 3),
      ),
      range("2036-10-12T00:00:00.000Z", "2037-01-12T00:00:00.000Z"),
      "some",
    ],
    [
      "monthly on the 31st (London)",
      timed(
        "2026-01-31T09:00:00.000Z",
        "2026-01-31T10:00:00.000Z",
        rule(MONTHLY),
      ),
      range("2036-02-01T00:00:00.000Z", "2037-02-01T00:00:00.000Z"),
      7,
    ],
    [
      "monthly, interval 3, on the 15th (London)",
      timed(
        "2026-01-15T09:00:00.000Z",
        "2026-01-15T10:00:00.000Z",
        rule(MONTHLY, 3),
      ),
      range("2036-01-20T00:00:00.000Z", "2037-01-20T00:00:00.000Z"),
      4,
    ],
    [
      "yearly, interval 4 (London)",
      timed(
        "2026-06-15T17:00:00.000Z",
        "2026-06-15T18:00:00.000Z",
        rule("yearly", 4),
      ),
      range("2036-06-15T00:00:00.000Z", "2046-07-01T00:00:00.000Z"),
      3,
    ],
    [
      "yearly on 29 February (UTC)",
      timed(
        "2028-02-29T12:00:00.000Z",
        "2028-02-29T13:00:00.000Z",
        rule("yearly", undefined, { tz: "UTC" }),
      ),
      range("2038-03-01T00:00:00.000Z", "2050-01-01T00:00:00.000Z"),
      3,
    ],
    [
      "a dated all-day weekly series (30 October to 1 November 2026)",
      datedSeries("2026-10-30", "2026-11-01", rule("weekly")),
      range("2036-11-01T00:00:00.000Z", "2036-12-01T00:00:00.000Z"),
      "some",
    ],
    [
      "a daily series 50 hours long, whose earlier occurrences straddle far.start",
      timed(
        "2026-01-15T15:00:00.000Z",
        "2026-01-17T17:00:00.000Z",
        rule("daily", undefined, { tz: NEW_YORK }),
      ),
      range("2036-01-15T16:00:00.000Z", "2036-01-20T00:00:00.000Z"),
      "some",
    ],
    [
      "a daily series whose until (20 January 2036) is inside the far range",
      timed(
        "2026-01-15T15:00:00.000Z",
        "2026-01-15T16:00:00.000Z",
        rule("daily", undefined, { tz: NEW_YORK, until: "2036-01-20" }),
      ),
      range("2036-01-15T00:00:00.000Z", "2036-02-01T00:00:00.000Z"),
      6,
    ],
    [
      "a daily series whose until (1 January 2030) is before the far range",
      timed(
        "2026-01-15T15:00:00.000Z",
        "2026-01-15T16:00:00.000Z",
        rule("daily", undefined, { tz: NEW_YORK, until: "2030-01-01" }),
      ),
      range("2036-01-01T00:00:00.000Z", "2036-02-01T00:00:00.000Z"),
      0,
    ],
    [
      "a daily series nine days long, whose occurrences from 6 January 2036 straddle far.start (beyond any three-day margin)",
      timed(
        "2026-01-15T15:00:00.000Z",
        "2026-01-24T15:00:00.000Z",
        rule("daily", undefined, { tz: NEW_YORK }),
      ),
      range("2036-01-15T00:00:00.000Z", "2036-01-16T00:00:00.000Z"),
      10,
    ],
  ];

  it.each(property)(
    "%s: expanding the far range equals expanding from the start and filtering",
    (_label, s, far, count) => {
      const got = run(s, far);
      // The instrument first: the property is not vacuous.
      if (count === "some") expect(got.length).toBeGreaterThan(0);
      else expect(got).toHaveLength(count);
      expect(got).toStrictEqual(fromStart(s, far));
    },
  );

  it("the 50-hour series really straddles: the far range returns occurrences that start before far.start (13 and 14 January 2036)", () => {
    const [, s, far] = property[8] as (typeof property)[number];
    const got = run(s, far);
    expect(got.slice(0, 2).map((o) => o.occurrenceDate)).toStrictEqual([
      "2036-01-13",
      "2036-01-14",
    ]);
    expect(Date.parse(got[1]?.startsAt ?? "")).toBeLessThan(
      far.start.getTime(),
    );
  });

  it("overrides ten years on are looked up by occurrenceDate and judged on generated times: the daily interval 2 New York series, 13 January 2036 cancelled and 15 January retitled, gives 11 January and the retitled 15th", () => {
    const s = timed(
      "2026-01-15T15:00:00.000Z",
      "2026-01-15T16:00:00.000Z",
      rule("daily", 2, { tz: NEW_YORK }),
    );
    expect(
      run(s, range("2036-01-10T00:00:00.000Z", "2036-01-17T00:00:00.000Z"), [
        override("2036-01-13", { cancelled: true }),
        override("2036-01-15", { title: "Moved" }),
      ]),
    ).toStrictEqual([
      timedAt(
        "2036-01-11",
        "2036-01-11T15:00:00.000Z",
        "2036-01-11T16:00:00.000Z",
      ),
      timedAt(
        "2036-01-15",
        "2036-01-15T15:00:00.000Z",
        "2036-01-15T16:00:00.000Z",
        "Moved",
      ),
    ]);
  });

  // PO decision 1. Settled: the series, the range, one untimed warm-up, the
  // median of nine, 20 ms. Walking from the start measured 72 ms here at
  // 42e2b46 (Block 5); not to be tuned.
  it("a month of a daily New York series ten years after its start returns in a median of under 20 ms over nine calls, after one warm-up", () => {
    const s = timed(
      "2026-01-15T15:00:00.000Z",
      "2026-01-15T16:00:00.000Z",
      rule("daily", undefined, { tz: NEW_YORK }),
    );
    const r = range("2036-01-01T00:00:00.000Z", "2036-02-01T00:00:00.000Z");
    // Warm-up, and the instrument: the timed call does the whole month.
    expect(expand(s, [], r)).toHaveLength(31);
    const ms: number[] = [];
    for (let i = 0; i < 9; i++) {
      const t0 = performance.now();
      expand(s, [], r);
      ms.push(performance.now() - t0);
    }
    ms.sort((a, b) => a - b);
    const median = ms[4] ?? Number.POSITIVE_INFINITY;
    expect(
      median,
      `median ${median.toFixed(2)} ms of [${ms.map((x) => x.toFixed(2)).join(", ")}]`,
    ).toBeLessThan(20);
  });

  it("a dated all-day daily series with interval 3 (from 1 November 2026), over 1 to 10 December 2026, gives 1, 4 and 7 December: the far jump steps by the interval, not by single days", () => {
    const s = datedSeries("2026-11-01", "2026-11-01", rule("daily", 3));
    expect(
      run(s, range("2026-12-01T00:00:00.000Z", "2026-12-10T00:00:00.000Z")),
    ).toStrictEqual([
      datedAt("2026-12-01", "2026-12-01"),
      datedAt("2026-12-04", "2026-12-04"),
      datedAt("2026-12-07", "2026-12-07"),
    ]);
  });
});

describe("CAL-127: the fixture carries the story's own cases (Block 6, AC-7)", () => {
  it("carries a case whose name starts with each of CAL-127 AC-1 to CAL-127 AC-6", () => {
    const missing = ["AC-1", "AC-2", "AC-3", "AC-4", "AC-5", "AC-6"]
      .map((ac) => `CAL-127 ${ac}`)
      .filter((prefix) => !cases.some((c) => c.name.startsWith(prefix)));
    expect(missing).toStrictEqual([]);
  });
});

// --- CAL-128: chosen weekdays, and the nth or last weekday of the month ----
//
// Contract Blocks 1-7 (story docs/backlog/stories/CAL-128.md). Every expected
// value is read out of the Contract (computed there by plain calendar
// arithmetic from the published offsets of London and New York), and was
// re-checked in RED by a throwaway script outside the tree that does not use
// the expander. Weekdays are 0 (Sunday) to 6 (Saturday), PO decision 1. A week
// runs Monday to Sunday (design/layout.md), PO decision 6. Nothing reads the
// host zone.

// Block 1: `Recurrence` gains optional `byWeekday` and `monthly`. Both are
// pinned at compile time by the object literals these two helpers build. A
// key that is absent is omitted, never set to undefined.
function weekdays(
  byWeekday: readonly number[],
  interval?: number,
  opts: { until?: string | null; tz?: string } = {},
): Recurrence {
  const until = opts.until ?? null;
  const tz = opts.tz ?? LONDON;
  return interval === undefined
    ? { freq: "weekly", byWeekday, until, tz }
    : { freq: "weekly", interval, byWeekday, until, tz };
}

function nthOrLast(
  monthly: "date" | "nth" | "last",
  interval?: number,
  opts: { until?: string | null; tz?: string } = {},
): Recurrence {
  const until = opts.until ?? null;
  const tz = opts.tz ?? LONDON;
  return interval === undefined
    ? { freq: MONTHLY, monthly, until, tz }
    : { freq: MONTHLY, interval, monthly, until, tz };
}

/** London 09:00-10:00 local on `date`: 08:00Z on BST, 09:00Z on GMT. */
function london(date: string, bst: boolean, title = "T"): Wire<Occurrence> {
  const h = bst ? "08" : "09";
  const e = bst ? "09" : "10";
  return timedAt(
    date,
    `${date}T${h}:00:00.000Z`,
    `${date}T${e}:00:00.000Z`,
    title,
  );
}

// Rule A of Block 2: London, Monday 12 October 2026 09:00-10:00.
const MON_12_OCT = [
  "2026-10-12T08:00:00.000Z",
  "2026-10-12T09:00:00.000Z",
] as const;
// Wednesday 14 October 2026 09:00-10:00 London (rule E).
const WED_14_OCT = [
  "2026-10-14T08:00:00.000Z",
  "2026-10-14T09:00:00.000Z",
] as const;

describe("CAL-128: a weekly series on chosen weekdays (Block 2, AC-1, AC-5)", () => {
  it("rule A with byWeekday written [4, 1, 4] is the set {Monday, Thursday}: exactly 12, 15, 19, 22 October (08:00Z), 26, 29 October, 2, 5 November (09:00Z), and no date twice", () => {
    const s = timed(...MON_12_OCT, weekdays([4, 1, 4]));
    expect(
      run(s, range("2026-10-01T00:00:00.000Z", "2026-11-09T00:00:00.000Z")),
    ).toStrictEqual([
      london("2026-10-12", true),
      london("2026-10-15", true),
      london("2026-10-19", true),
      london("2026-10-22", true),
      london("2026-10-26", false),
      london("2026-10-29", false),
      london("2026-11-02", false),
      london("2026-11-05", false),
    ]);
  });

  it("AC-5 (rule E2): byWeekday [1, 4] with interval 2, started Wednesday 14 October, gives the start and its Wednesday again in the next on-week: 14, 15 October (08:00Z), 26, 28, 29 October (09:00Z)", () => {
    const s = timed(...WED_14_OCT, weekdays([1, 4], 2));
    expect(
      run(s, range("2026-10-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z")),
    ).toStrictEqual([
      london("2026-10-14", true),
      london("2026-10-15", true),
      london("2026-10-26", false),
      london("2026-10-28", false),
      london("2026-10-29", false),
    ]);
  });

  it("the start's weekday is read in the series' zone: stored 1 February 2026 04:30Z, New York, it is 23:30 Saturday 31 January, so byWeekday [1] interval 2 gives Saturday 31 January, Monday 9 February and Saturday 14 February (local)", () => {
    const s = timed(
      "2026-02-01T04:30:00.000Z",
      "2026-02-01T05:00:00.000Z",
      weekdays([1], 2, { tz: NEW_YORK }),
    );
    expect(
      run(s, range("2026-01-25T00:00:00.000Z", "2026-02-16T00:00:00.000Z")),
    ).toStrictEqual([
      timedAt(
        "2026-01-31",
        "2026-02-01T04:30:00.000Z",
        "2026-02-01T05:00:00.000Z",
      ),
      timedAt(
        "2026-02-09",
        "2026-02-10T04:30:00.000Z",
        "2026-02-10T05:00:00.000Z",
      ),
      timedAt(
        "2026-02-14",
        "2026-02-15T04:30:00.000Z",
        "2026-02-15T05:00:00.000Z",
      ),
    ]);
  });

  // These compare a weekday rule with its v1 twin and pass on arrival
  // (today's expander ignores byWeekday). Earned by DV-4's group in GATES.
  it.each<[string, readonly number[]]>([
    ["an empty byWeekday", []],
    ["byWeekday holding only the start's weekday (Monday)", [1]],
  ])(
    "%s expands exactly as the v1 weekly rule with no byWeekday key, interval 1 and 2",
    (_label, byWeekday) => {
      const r = range("2026-10-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z");
      for (const interval of [undefined, 2]) {
        const got = run(timed(...MON_12_OCT, weekdays(byWeekday, interval)), r);
        expect(got.length).toBeGreaterThan(1);
        expect(got).toStrictEqual(
          run(timed(...MON_12_OCT, rule("weekly", interval)), r),
        );
      }
    },
  );

  it("a dated all-day two-day series on Monday and Tuesday (dated 12 to 13 October) gives overlapping occurrences, each generated on its own and none merged: 12-13, 13-14 and 19-20 October", () => {
    const s = datedSeries("2026-10-12", "2026-10-13", weekdays([1, 2]));
    expect(
      run(s, range("2026-10-12T00:00:00.000Z", "2026-10-20T00:00:00.000Z")),
    ).toStrictEqual([
      datedAt("2026-10-12", "2026-10-13"),
      datedAt("2026-10-13", "2026-10-14"),
      datedAt("2026-10-19", "2026-10-20"),
    ]);
  });
});

describe("CAL-128: a monthly series on the nth or last weekday (Block 3, AC-2, AC-3, AC-4)", () => {
  const YEAR_2026 = range(
    "2026-01-01T00:00:00.000Z",
    "2027-01-01T00:00:00.000Z",
  );
  const TUE_13_JAN = [
    "2026-01-13T09:00:00.000Z",
    "2026-01-13T10:00:00.000Z",
  ] as const;
  const FRI_30_JAN = [
    "2026-01-30T09:00:00.000Z",
    "2026-01-30T10:00:00.000Z",
  ] as const;

  it("AC-2: nth from the second Tuesday (13 January 2026) with interval 3 gives 13 January (09:00Z), 14 April, 14 July and 13 October (08:00Z)", () => {
    const s = timed(...TUE_13_JAN, nthOrLast("nth", 3));
    expect(run(s, YEAR_2026)).toStrictEqual([
      london("2026-01-13", false),
      london("2026-04-14", true),
      london("2026-07-14", true),
      london("2026-10-13", true),
    ]);
  });

  // R-1 (diff review round 1, finding 1): a start on day 14, a multiple of
  // 7, is the second Tuesday (days 8-14, Block 3), not the third.
  it("AC-2: nth from Tuesday 14 April 2026 (day 14, the second Tuesday) gives exactly 14 April, 12 May, 9 June and 14 July (08:00Z), never the third Tuesday", () => {
    const s = timed(
      "2026-04-14T08:00:00.000Z",
      "2026-04-14T09:00:00.000Z",
      nthOrLast("nth"),
    );
    expect(
      run(s, range("2026-04-01T00:00:00.000Z", "2026-08-01T00:00:00.000Z")),
    ).toStrictEqual([
      london("2026-04-14", true),
      london("2026-05-12", true),
      london("2026-06-09", true),
      london("2026-07-14", true),
    ]);
  });

  it("AC-3: nth from the fifth Friday (30 January 2026) with interval 2, over January 2026 to February 2027, gives 30 January, 29 May, 31 July 2026 and 29 January 2027: March, September and November are skipped, not replaced, and the step is not re-anchored", () => {
    const s = timed(...FRI_30_JAN, nthOrLast("nth", 2));
    expect(
      dates(
        expand(
          s,
          [],
          range("2026-01-01T00:00:00.000Z", "2027-03-01T00:00:00.000Z"),
        ),
      ),
    ).toStrictEqual(["2026-01-30", "2026-05-29", "2026-07-31", "2027-01-29"]);
  });

  it("AC-3: the fifth-Friday series over February to April 2026 (no fifth Friday) returns [] and returns: the search is bounded by the range, not by finding a date", () => {
    const s = timed(...FRI_30_JAN, nthOrLast("nth"));
    expect(
      run(s, range("2026-02-01T00:00:00.000Z", "2026-05-01T00:00:00.000Z")),
    ).toStrictEqual([]);
  });

  it("AC-4: last from 30 January 2026 with interval 3, to February 2027, gives 30 January, 24 April, 31 July, 30 October 2026 and 29 January 2027", () => {
    const s = timed(...FRI_30_JAN, nthOrLast("last", 3));
    expect(
      dates(
        expand(
          s,
          [],
          range("2026-01-01T00:00:00.000Z", "2027-02-01T00:00:00.000Z"),
        ),
      ),
    ).toStrictEqual([
      "2026-01-30",
      "2026-04-24",
      "2026-07-31",
      "2026-10-30",
      "2027-01-29",
    ]);
  });

  it("AC-4: fourth is not last - from Tuesday 27 January 2026 (the fourth and the last Tuesday), nth gives 24 March and last gives 31 March, over January to April 2026", () => {
    const r = range("2026-01-01T00:00:00.000Z", "2026-05-01T00:00:00.000Z");
    const start = [
      "2026-01-27T09:00:00.000Z",
      "2026-01-27T10:00:00.000Z",
    ] as const;
    expect(
      dates(expand(timed(...start, nthOrLast("nth")), [], r)),
    ).toStrictEqual(["2026-01-27", "2026-02-24", "2026-03-24", "2026-04-28"]);
    expect(
      dates(expand(timed(...start, nthOrLast("last")), [], r)),
    ).toStrictEqual(["2026-01-27", "2026-02-24", "2026-03-31", "2026-04-28"]);
  });

  it("PO decision 3: last from a start that is not the last such weekday (Friday 9 January 2026, the second) occurs on its start, then on the last Friday of each later month - 27 February, 27 March, 24 April - and not on 30 January", () => {
    const s = timed(
      "2026-01-09T09:00:00.000Z",
      "2026-01-09T10:00:00.000Z",
      nthOrLast("last"),
    );
    expect(
      dates(
        expand(
          s,
          [],
          range("2026-01-01T00:00:00.000Z", "2026-05-01T00:00:00.000Z"),
        ),
      ),
    ).toStrictEqual(["2026-01-09", "2026-02-27", "2026-03-27", "2026-04-24"]);
  });

  it("the weekday and the ordinal are read in the series' zone: stored 1 February 2026 04:30Z, New York, nth is the fifth Saturday (23:30 on 31 January), giving 31 January, 30 May, 29 August and 31 October (local)", () => {
    const s = timed(
      "2026-02-01T04:30:00.000Z",
      "2026-02-01T05:00:00.000Z",
      nthOrLast("nth", undefined, { tz: NEW_YORK }),
    );
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z")),
    ).toStrictEqual([
      timedAt(
        "2026-01-31",
        "2026-02-01T04:30:00.000Z",
        "2026-02-01T05:00:00.000Z",
      ),
      timedAt(
        "2026-05-30",
        "2026-05-31T03:30:00.000Z",
        "2026-05-31T04:00:00.000Z",
      ),
      timedAt(
        "2026-08-29",
        "2026-08-30T03:30:00.000Z",
        "2026-08-30T04:00:00.000Z",
      ),
      timedAt(
        "2026-10-31",
        "2026-11-01T03:30:00.000Z",
        "2026-11-01T04:00:00.000Z",
      ),
    ]);
  });

  it("AC-6: a dated all-day nth series dated Sunday 22 February 2026 (the fourth Sunday) gives 22 February, 22 March and 26 April by dates alone", () => {
    const s = datedSeries("2026-02-22", "2026-02-22", nthOrLast("nth"));
    expect(
      run(s, range("2026-02-01T00:00:00.000Z", "2026-05-01T00:00:00.000Z")),
    ).toStrictEqual([
      datedAt("2026-02-22", "2026-02-22"),
      datedAt("2026-03-22", "2026-03-22"),
      datedAt("2026-04-26", "2026-04-26"),
    ]);
  });
});

describe("CAL-128: all-day and timed weekday rules across a clock change (Block 6, AC-6)", () => {
  it("a not-dated whole-day London row (local midnights 18 October 23:00Z to 19 October 23:00Z) on Monday and Thursday stays on whole local days across 25 October: 19 and 22 October at 23:00Z the evening before, 26 and 29 October at 00:00Z", () => {
    const s: Series = {
      ...timed(
        "2026-10-18T23:00:00.000Z",
        "2026-10-19T23:00:00.000Z",
        weekdays([1, 4]),
      ),
      allDay: true,
    };
    const whole = (d: string, from: string, to: string): Wire<Occurrence> => ({
      ...timedAt(d, from, to),
      allDay: true,
    });
    expect(
      run(s, range("2026-10-18T00:00:00.000Z", "2026-10-31T00:00:00.000Z")),
    ).toStrictEqual([
      whole(
        "2026-10-19",
        "2026-10-18T23:00:00.000Z",
        "2026-10-19T23:00:00.000Z",
      ),
      whole(
        "2026-10-22",
        "2026-10-21T23:00:00.000Z",
        "2026-10-22T23:00:00.000Z",
      ),
      whole(
        "2026-10-26",
        "2026-10-26T00:00:00.000Z",
        "2026-10-27T00:00:00.000Z",
      ),
      whole(
        "2026-10-29",
        "2026-10-29T00:00:00.000Z",
        "2026-10-30T00:00:00.000Z",
      ),
    ]);
  });
});

describe("CAL-128: a malformed byWeekday or monthly throws a RangeError; a key on another frequency is not read (Block 4, PO decisions 2 and 4)", () => {
  const badWeekdays: [string, unknown][] = [
    ["the number 1", 1],
    ['the string "MO"', "MO"],
    ["[7]", [7]],
    ["[-1]", [-1]],
    ["[1.5]", [1.5]],
    ["[NaN]", [Number.NaN]],
    ['["1"]', ["1"]],
  ];
  const badMonthly: [string, unknown][] = [
    ['"first"', "first"],
    ['"NTH"', "NTH"],
    ['""', ""],
    ["5", 5],
  ];
  const asWeekdays = (v: unknown) => v as readonly number[];
  const asMonthly = (v: unknown) => v as "date" | "nth" | "last";

  it.each(badWeekdays)(
    "byWeekday %s on a timed weekly series throws RangeError",
    (_label, v) => {
      const s = timed(...MON_12_OCT, weekdays(asWeekdays(v)));
      expect(() =>
        expand(
          s,
          [],
          range("2026-10-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"),
        ),
      ).toThrow(RangeError);
    },
  );

  it.each(badWeekdays)(
    "byWeekday %s on a dated all-day weekly series throws RangeError",
    (_label, v) => {
      const s = datedSeries(
        "2026-10-12",
        "2026-10-12",
        weekdays(asWeekdays(v)),
      );
      expect(() =>
        expand(
          s,
          [],
          range("2026-10-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"),
        ),
      ).toThrow(RangeError);
    },
  );

  it.each(badWeekdays)(
    "byWeekday %s throws before generating anything: over a range wholly before the series too",
    (_label, v) => {
      const s = timed(...MON_12_OCT, weekdays(asWeekdays(v)));
      expect(() =>
        expand(
          s,
          [],
          range("2025-01-01T00:00:00.000Z", "2025-02-01T00:00:00.000Z"),
        ),
      ).toThrow(RangeError);
    },
  );

  it.each(badMonthly)(
    "monthly %s on a timed monthly series throws RangeError",
    (_label, v) => {
      const s = timed(
        "2026-01-13T09:00:00.000Z",
        "2026-01-13T10:00:00.000Z",
        nthOrLast(asMonthly(v)),
      );
      expect(() =>
        expand(
          s,
          [],
          range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
        ),
      ).toThrow(RangeError);
    },
  );

  it.each(badMonthly)(
    "monthly %s on a dated all-day monthly series throws RangeError",
    (_label, v) => {
      const s = datedSeries(
        "2026-01-13",
        "2026-01-13",
        nthOrLast(asMonthly(v)),
      );
      expect(() =>
        expand(
          s,
          [],
          range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
        ),
      ).toThrow(RangeError);
    },
  );

  it.each(badMonthly)(
    "monthly %s throws before generating anything: over a range wholly before the series too",
    (_label, v) => {
      const s = timed(
        "2026-01-13T09:00:00.000Z",
        "2026-01-13T10:00:00.000Z",
        nthOrLast(asMonthly(v)),
      );
      expect(() =>
        expand(
          s,
          [],
          range("2025-01-01T00:00:00.000Z", "2025-02-01T00:00:00.000Z"),
        ),
      ).toThrow(RangeError);
    },
  );

  // The tests below pass on arrival: today's expander reads neither key.
  // DV-4 earns the group in GATES by mutating "date" to read as "nth".
  it('monthly "date" is the default: a London series started 31 January 2026 gives CAL-127\'s seven 31sts of 2026', () => {
    const s = timed(
      "2026-01-31T09:00:00.000Z",
      "2026-01-31T10:00:00.000Z",
      nthOrLast("date"),
    );
    expect(
      dates(
        expand(
          s,
          [],
          range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
        ),
      ),
    ).toStrictEqual([
      "2026-01-31",
      "2026-03-31",
      "2026-05-31",
      "2026-07-31",
      "2026-08-31",
      "2026-10-31",
      "2026-12-31",
    ]);
  });

  it.each<[string, Recurrence, Recurrence, Range]>([
    [
      "byWeekday [1, 4] on a daily rule",
      { freq: "daily", byWeekday: [1, 4], until: null, tz: LONDON },
      rule("daily"),
      range("2026-10-12T00:00:00.000Z", "2026-10-20T00:00:00.000Z"),
    ],
    [
      'the malformed byWeekday "MO" on a daily rule (not read, so not checked)',
      {
        freq: "daily",
        byWeekday: asWeekdays("MO"),
        until: null,
        tz: LONDON,
      },
      rule("daily"),
      range("2026-10-12T00:00:00.000Z", "2026-10-20T00:00:00.000Z"),
    ],
    [
      "byWeekday [1, 4] on a monthly rule",
      { freq: MONTHLY, byWeekday: [1, 4], until: null, tz: LONDON },
      rule(MONTHLY),
      range("2026-10-01T00:00:00.000Z", "2027-04-01T00:00:00.000Z"),
    ],
    [
      'monthly "nth" on a weekly rule',
      { freq: "weekly", monthly: "nth", until: null, tz: LONDON },
      rule("weekly"),
      range("2026-10-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
    ],
    [
      'the malformed monthly "first" on a weekly rule (not read, so not checked)',
      {
        freq: "weekly",
        monthly: asMonthly("first"),
        until: null,
        tz: LONDON,
      },
      rule("weekly"),
      range("2026-10-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
    ],
    [
      'monthly "last" on a yearly rule',
      { freq: "yearly", monthly: "last", until: null, tz: LONDON },
      rule("yearly"),
      range("2026-01-01T00:00:00.000Z", "2030-01-01T00:00:00.000Z"),
    ],
  ])(
    "%s expands exactly as the rule without it, and does not throw",
    (_label, withKey, without, r) => {
      const got = run(timed(...MON_12_OCT, withKey), r);
      expect(got.length).toBeGreaterThan(1);
      expect(got).toStrictEqual(run(timed(...MON_12_OCT, without), r));
    },
  );
});

describe("CAL-128: until and overrides on a weekday rule (Block 4)", () => {
  const r = range("2026-10-01T00:00:00.000Z", "2026-11-09T00:00:00.000Z");

  it("until is inclusive on occurrenceDate: rule A until 22 October ends with Thursday 22 October; until 21 October ends with Monday 19 October", () => {
    expect(
      dates(
        expand(
          timed(
            ...MON_12_OCT,
            weekdays([1, 4], undefined, { until: "2026-10-22" }),
          ),
          [],
          r,
        ),
      ),
    ).toStrictEqual(["2026-10-12", "2026-10-15", "2026-10-19", "2026-10-22"]);
    expect(
      dates(
        expand(
          timed(
            ...MON_12_OCT,
            weekdays([1, 4], undefined, { until: "2026-10-21" }),
          ),
          [],
          r,
        ),
      ),
    ).toStrictEqual(["2026-10-12", "2026-10-15", "2026-10-19"]);
  });

  it("each weekday's occurrence has its own override: on rule A, 15 October cancelled and 19 October retitled changes those two and nothing else", () => {
    expect(
      run(timed(...MON_12_OCT, weekdays([1, 4])), r, [
        override("2026-10-15", { cancelled: true }),
        override("2026-10-19", { title: "Moved" }),
      ]),
    ).toStrictEqual([
      london("2026-10-12", true),
      london("2026-10-19", true, "Moved"),
      london("2026-10-22", true),
      london("2026-10-26", false),
      london("2026-10-29", false),
      london("2026-11-02", false),
      london("2026-11-05", false),
    ]);
  });

  it("an override keyed on a date rule B does not generate (Monday 19 October, an off week) does nothing", () => {
    const b = range("2026-10-01T00:00:00.000Z", "2026-11-16T00:00:00.000Z");
    expect(
      run(timed(...MON_12_OCT, weekdays([1, 4], 2)), b, [
        override("2026-10-19", { title: "Moved" }),
      ]),
    ).toStrictEqual([
      london("2026-10-12", true),
      london("2026-10-15", true),
      london("2026-10-26", false),
      london("2026-10-29", false),
      london("2026-11-09", false),
      london("2026-11-12", false),
    ]);
  });
});

describe("CAL-128: a range ten years on gives what expanding from the start gives, for weekday and nth/last rules (Block 5, AC-1)", () => {
  const fromStart = (s: Series, far: Range) =>
    run(s, { start: s.startsAt, end: far.end }).filter(
      (o) => Date.parse(o.endsAt) > far.start.getTime(),
    );

  const OCT_2036 = range(
    "2036-10-06T00:00:00.000Z",
    "2036-11-03T00:00:00.000Z",
  );
  const FEB_2036_TO_FEB_2037 = range(
    "2036-02-01T00:00:00.000Z",
    "2037-02-01T00:00:00.000Z",
  );
  // Monday 12 January 2026 10:00 New York (15:00Z), one hour.
  const NY_MON_12_JAN = [
    "2026-01-12T15:00:00.000Z",
    "2026-01-12T16:00:00.000Z",
  ] as const;

  // [label, series, far range, how many occurrences far must hold]. Each
  // count was computed by hand in RED (story, ## Test plan); the equality
  // half compares the expander with itself and is earned by DV-2.
  const property: [string, Series, Range, number][] = [
    [
      "[1, 4], no interval (London, from Monday 12 October 2026)",
      timed(...MON_12_OCT, weekdays([1, 4])),
      OCT_2036,
      8,
    ],
    [
      "[1, 4], interval 2 (London, from Monday 12 October 2026)",
      timed(...MON_12_OCT, weekdays([1, 4], 2)),
      OCT_2036,
      4,
    ],
    [
      "[0, 4], interval 2 (London, from Thursday 15 October 2026)",
      timed(
        "2026-10-15T08:00:00.000Z",
        "2026-10-15T09:00:00.000Z",
        weekdays([0, 4], 2),
      ),
      OCT_2036,
      4,
    ],
    [
      "all seven weekdays (New York, from 15 January 2026)",
      timed(
        "2026-01-15T15:00:00.000Z",
        "2026-01-15T16:00:00.000Z",
        weekdays([0, 1, 2, 3, 4, 5, 6], undefined, { tz: NEW_YORK }),
      ),
      range("2036-01-01T00:00:00.000Z", "2036-02-01T00:00:00.000Z"),
      31,
    ],
    [
      "a dated all-day [0, 6] series (dated Saturday 24 October 2026)",
      datedSeries("2026-10-24", "2026-10-24", weekdays([0, 6])),
      range("2036-11-01T00:00:00.000Z", "2036-12-01T00:00:00.000Z"),
      10,
    ],
    [
      'monthly "nth" on the second Tuesday (London, from 13 January 2026)',
      timed(
        "2026-01-13T09:00:00.000Z",
        "2026-01-13T10:00:00.000Z",
        nthOrLast("nth"),
      ),
      FEB_2036_TO_FEB_2037,
      12,
    ],
    [
      'monthly "nth" on the fifth Friday (London, from 30 January 2026)',
      timed(
        "2026-01-30T09:00:00.000Z",
        "2026-01-30T10:00:00.000Z",
        nthOrLast("nth"),
      ),
      FEB_2036_TO_FEB_2037,
      5,
    ],
    [
      'monthly "last" Friday (London, from 30 January 2026)',
      timed(
        "2026-01-30T09:00:00.000Z",
        "2026-01-30T10:00:00.000Z",
        nthOrLast("last"),
      ),
      FEB_2036_TO_FEB_2037,
      12,
    ],
    [
      "[1, 4] 50 hours long (New York), whose Thursday 17 January 2036 occurrence straddles far.start",
      timed(
        "2026-01-12T15:00:00.000Z",
        "2026-01-14T17:00:00.000Z",
        weekdays([1, 4], undefined, { tz: NEW_YORK }),
      ),
      range("2036-01-18T00:00:00.000Z", "2036-01-25T00:00:00.000Z"),
      3,
    ],
    [
      "[1, 4] (New York) whose until (Thursday 24 January 2036) is inside the far range",
      timed(
        ...NY_MON_12_JAN,
        weekdays([1, 4], undefined, { tz: NEW_YORK, until: "2036-01-24" }),
      ),
      range("2036-01-15T00:00:00.000Z", "2036-02-01T00:00:00.000Z"),
      3,
    ],
    [
      "[1, 4] (New York) whose until (1 January 2030) is before the far range",
      timed(
        ...NY_MON_12_JAN,
        weekdays([1, 4], undefined, { tz: NEW_YORK, until: "2030-01-01" }),
      ),
      range("2036-01-01T00:00:00.000Z", "2036-02-01T00:00:00.000Z"),
      0,
    ],
  ];

  it.each(property)(
    "%s: expanding the far range equals expanding from the start and filtering",
    (_label, s, far, count) => {
      const got = run(s, far);
      // The instrument first: the property is not vacuous.
      expect(got).toHaveLength(count);
      expect(got).toStrictEqual(fromStart(s, far));
    },
  );

  it("the 50-hour weekday series really straddles: the far range returns Thursday 17 January 2036, which starts before far.start, then 21 and 24 January", () => {
    const [, s, far] = property[8] as (typeof property)[number];
    const got = run(s, far);
    expect(got.map((o) => o.occurrenceDate)).toStrictEqual([
      "2036-01-17",
      "2036-01-21",
      "2036-01-24",
    ]);
    expect(Date.parse(got[0]?.startsAt ?? "")).toBeLessThan(
      far.start.getTime(),
    );
  });

  // R-2 (diff review round 1, finding 2): a dated far range that begins on
  // the second day of the cycle (Sunday), written out, not compared with the
  // expander.
  it("a dated all-day [0, 6] series (dated Saturday 24 October 2026) over 2 to 10 November 2036, a range starting on a Sunday mid-cycle, gives exactly 2, 8 and 9 November: the Sunday it starts on is not dropped", () => {
    const s = datedSeries("2026-10-24", "2026-10-24", weekdays([0, 6]));
    expect(
      run(s, range("2036-11-02T00:00:00.000Z", "2036-11-10T00:00:00.000Z")),
    ).toStrictEqual([
      datedAt("2036-11-02", "2036-11-02"),
      datedAt("2036-11-08", "2036-11-08"),
      datedAt("2036-11-09", "2036-11-09"),
    ]);
  });

  it("overrides ten years on: rule B over 6 October to 3 November 2036, 13 October cancelled and 30 October retitled, gives 16 October (08:00Z), 27 October and the retitled 30th (09:00Z)", () => {
    expect(
      run(timed(...MON_12_OCT, weekdays([1, 4], 2)), OCT_2036, [
        override("2036-10-13", { cancelled: true }),
        override("2036-10-30", { title: "Moved" }),
      ]),
    ).toStrictEqual([
      london("2036-10-16", true),
      london("2036-10-27", false),
      london("2036-10-30", false, "Moved"),
    ]);
  });

  // PO decision 5. Settled: CAL-127's series shape, range, one untimed
  // warm-up, the median of nine, 20 ms; not to be tuned. The count is in the
  // same test so it never passes for being fast and wrong (today's expander
  // gives 5 Thursdays).
  it("a month of an every-weekday New York series ten years after its start returns exactly 31 occurrences at 15:00Z-16:00Z, in a median of under 20 ms over nine calls, after one warm-up", () => {
    const s = timed(
      "2026-01-15T15:00:00.000Z",
      "2026-01-15T16:00:00.000Z",
      weekdays([0, 1, 2, 3, 4, 5, 6], undefined, { tz: NEW_YORK }),
    );
    const r = range("2036-01-01T00:00:00.000Z", "2036-02-01T00:00:00.000Z");
    // Warm-up, and the instrument: the timed call does the whole month.
    const warm = run(s, r);
    expect(warm).toHaveLength(31);
    const wrongTimes = warm.filter(
      (o) =>
        o.startsAt.slice(11) !== "15:00:00.000Z" ||
        o.endsAt.slice(11) !== "16:00:00.000Z",
    );
    expect(wrongTimes).toStrictEqual([]);
    const ms: number[] = [];
    for (let i = 0; i < 9; i++) {
      const t0 = performance.now();
      expand(s, [], r);
      ms.push(performance.now() - t0);
    }
    ms.sort((a, b) => a - b);
    const median = ms[4] ?? Number.POSITIVE_INFINITY;
    expect(
      median,
      `median ${median.toFixed(2)} ms of [${ms.map((x) => x.toFixed(2)).join(", ")}]`,
    ).toBeLessThan(20);
  });
});

describe("CAL-128: the fixture carries the story's own cases (Block 7, AC-7)", () => {
  it("carries a case whose name starts with each of CAL-128 AC-1 to CAL-128 AC-6", () => {
    const missing = ["AC-1", "AC-2", "AC-3", "AC-4", "AC-5", "AC-6"]
      .map((ac) => `CAL-128 ${ac}`)
      .filter((prefix) => !cases.some((c) => c.name.startsWith(prefix)));
    expect(missing).toStrictEqual([]);
  });
});

// --- CAL-129: a series can end after a number of times ---------------------
//
// Contract Blocks 1-6 (story docs/backlog/stories/CAL-129.md). Every expected
// value is read out of the Contract (computed there by plain calendar
// arithmetic from the published offsets of London and New York), and the far
// ones (the 999th of each rule, the offsets on those dates) were re-checked in
// RED by a throwaway script outside the tree that does not use the expander.
// "Exactly" is equality of the whole result, never a length or a membership.
// Nothing reads the host zone.

// Block 1: `Recurrence` gains an optional `count`. It is pinned at compile
// time by the object literal this helper builds: `count` is written as its
// own key, so a `Recurrence` without it is an excess-property error.
function counted(r: Recurrence, count: number): Recurrence {
  const c: Recurrence = { ...r, count };
  return c;
}

const OCT_2026_TO_FEB_2027 = () =>
  range("2026-10-01T00:00:00.000Z", "2027-02-01T00:00:00.000Z");

/** W10 (Block 2): weekly, London, Monday 12 October 2026 09:00-10:00, 10 times. */
const w10 = (until: string | null = null) =>
  timed(...MON_12_OCT, counted(rule("weekly", undefined, { until }), 10));

/** W10's whole result: 12, 19 October (BST); 26 October to 14 December (GMT). */
const W10_ALL = (): Wire<Occurrence>[] => [
  london("2026-10-12", true),
  london("2026-10-19", true),
  london("2026-10-26", false),
  london("2026-11-02", false),
  london("2026-11-09", false),
  london("2026-11-16", false),
  london("2026-11-23", false),
  london("2026-11-30", false),
  london("2026-12-07", false),
  london("2026-12-14", false),
];

describe("CAL-129: a series is its first N generated occurrences from the start, over any range (Block 2, AC-1, AC-4)", () => {
  it("AC-1: W10 over October 2026 to January 2027 is exactly its ten Mondays, 12 October to 14 December, and not 21 December", () => {
    expect(run(w10(), OCT_2026_TO_FEB_2027())).toStrictEqual(W10_ALL());
  });

  it("AC-1: W10 over December 2026 gives exactly 7 and 14 December: the series has ended before 21 December", () => {
    expect(
      run(w10(), range("2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z")),
    ).toStrictEqual([london("2026-12-07", false), london("2026-12-14", false)]);
  });

  it("AC-1: a range opening at 09:30Z on 14 December, inside the tenth, gives exactly the tenth", () => {
    expect(
      run(w10(), range("2026-12-14T09:30:00.000Z", "2027-06-01T00:00:00.000Z")),
    ).toStrictEqual([london("2026-12-14", false)]);
  });

  it("AC-1: a range opening at 10:00Z on 14 December, where the tenth ends, is empty", () => {
    expect(
      run(w10(), range("2026-12-14T10:00:00.000Z", "2027-06-01T00:00:00.000Z")),
    ).toStrictEqual([]);
  });

  it("AC-1: a ten-year range after the tenth, 15 December 2026 to 15 December 2036, is empty", () => {
    expect(
      run(w10(), range("2026-12-15T00:00:00.000Z", "2036-12-15T00:00:00.000Z")),
    ).toStrictEqual([]);
  });

  it("AC-4: a weekly series with count 1 is its start alone, 12 October", () => {
    const s = timed(...MON_12_OCT, counted(rule("weekly"), 1));
    expect(run(s, OCT_2026_TO_FEB_2027())).toStrictEqual([
      london("2026-10-12", true),
    ]);
  });

  it("AC-4: a weekly series with count 1 over a range opening the day after its start is empty", () => {
    const s = timed(...MON_12_OCT, counted(rule("weekly"), 1));
    expect(
      run(s, range("2026-10-13T00:00:00.000Z", "2027-02-01T00:00:00.000Z")),
    ).toStrictEqual([]);
  });

  it("AC-4: Monday and Thursday with count 1 is the start alone, Monday 12 October - not Thursday 15 October of the same week", () => {
    const s = timed(...MON_12_OCT, counted(weekdays([1, 4]), 1));
    expect(run(s, OCT_2026_TO_FEB_2027())).toStrictEqual([
      london("2026-10-12", true),
    ]);
  });

  it("a daily series every 3 days, 10 times, is ten occurrences 3 days apart: 12 to 24 October (08:00Z), 27 October to 8 November (09:00Z), and not 11 November", () => {
    const s = timed(...MON_12_OCT, counted(rule("daily", 3), 10));
    expect(run(s, OCT_2026_TO_FEB_2027())).toStrictEqual([
      london("2026-10-12", true),
      london("2026-10-15", true),
      london("2026-10-18", true),
      london("2026-10-21", true),
      london("2026-10-24", true),
      london("2026-10-27", false),
      london("2026-10-30", false),
      london("2026-11-02", false),
      london("2026-11-05", false),
      london("2026-11-08", false),
    ]);
  });
});

describe("CAL-129: count with chosen weekdays (Block 2, AC-7)", () => {
  it("AC-7: Monday and Thursday from Monday 12 October, 4 times, is exactly 12, 15, 19 and 22 October", () => {
    const s = timed(...MON_12_OCT, counted(weekdays([1, 4]), 4));
    expect(run(s, OCT_2026_TO_FEB_2027())).toStrictEqual([
      london("2026-10-12", true),
      london("2026-10-15", true),
      london("2026-10-19", true),
      london("2026-10-22", true),
    ]);
  });

  it("AC-7: 5 times ends mid-week: 12, 15, 19, 22 October and Monday 26 October (09:00Z), not Thursday 29 October", () => {
    const s = timed(...MON_12_OCT, counted(weekdays([1, 4]), 5));
    expect(run(s, OCT_2026_TO_FEB_2027())).toStrictEqual([
      london("2026-10-12", true),
      london("2026-10-15", true),
      london("2026-10-19", true),
      london("2026-10-22", true),
      london("2026-10-26", false),
    ]);
  });

  it("AC-7: the epic's rule, every 2 weeks on Monday and Thursday, 10 times: 12, 15, 26, 29 October, 9, 12, 23, 26 November, 7, 10 December, and not 21 December", () => {
    const s = timed(...MON_12_OCT, counted(weekdays([1, 4], 2), 10));
    expect(run(s, OCT_2026_TO_FEB_2027())).toStrictEqual([
      london("2026-10-12", true),
      london("2026-10-15", true),
      london("2026-10-26", false),
      london("2026-10-29", false),
      london("2026-11-09", false),
      london("2026-11-12", false),
      london("2026-11-23", false),
      london("2026-11-26", false),
      london("2026-12-07", false),
      london("2026-12-10", false),
    ]);
  });

  it("AC-7: a start not in the list (Wednesday 14 October) uses a slot each time it recurs: 14, 15, 19, 21 October, not Thursday 22 October", () => {
    const s = timed(...WED_14_OCT, counted(weekdays([1, 4]), 4));
    expect(run(s, OCT_2026_TO_FEB_2027())).toStrictEqual([
      london("2026-10-14", true),
      london("2026-10-15", true),
      london("2026-10-19", true),
      london("2026-10-21", true),
    ]);
  });

  it("AC-7: a Thursday 15 October start every 2 weeks on Monday and Thursday, 4 times: Monday 12 October uses no slot; 15, 26, 29 October and 9 November, not Thursday 12 November", () => {
    const s = timed(
      "2026-10-15T08:00:00.000Z",
      "2026-10-15T09:00:00.000Z",
      counted(weekdays([1, 4], 2), 4),
    );
    expect(run(s, OCT_2026_TO_FEB_2027())).toStrictEqual([
      london("2026-10-15", true),
      london("2026-10-26", false),
      london("2026-10-29", false),
      london("2026-11-09", false),
    ]);
  });
});

describe("CAL-129: a month or year with no occurrence uses no slot (Block 2, PO decision 1)", () => {
  it("monthly on the 31st from 31 January 2026, 4 times, is 31 January, 31 March, 31 May, 31 July, and not 31 August", () => {
    const s = timed(
      "2026-01-31T09:00:00.000Z",
      "2026-01-31T10:00:00.000Z",
      counted(rule(MONTHLY), 4),
    );
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z")),
    ).toStrictEqual([
      london("2026-01-31", false),
      london("2026-03-31", true),
      london("2026-05-31", true),
      london("2026-07-31", true),
    ]);
  });

  it('monthly "nth" from Friday 30 January 2026 (the fifth Friday), 3 times, is 30 January, 29 May, 31 July, and not 30 October', () => {
    const s = timed(
      "2026-01-30T09:00:00.000Z",
      "2026-01-30T10:00:00.000Z",
      counted(nthOrLast("nth"), 3),
    );
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z")),
    ).toStrictEqual([
      london("2026-01-30", false),
      london("2026-05-29", true),
      london("2026-07-31", true),
    ]);
  });

  it("every 3 months on the last Friday, 4 times, from 30 January 2026: 30 January, 24 April, 31 July, 30 October, and not 29 January 2027", () => {
    const s = timed(
      "2026-01-30T09:00:00.000Z",
      "2026-01-30T10:00:00.000Z",
      counted(nthOrLast("last", 3), 4),
    );
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2027-03-01T00:00:00.000Z")),
    ).toStrictEqual([
      london("2026-01-30", false),
      london("2026-04-24", true),
      london("2026-07-31", true),
      london("2026-10-30", false),
    ]);
  });

  it("yearly from Tuesday 29 February 2028, 2 times, is 29 February 2028 and 2032, and not 2036: 2029 to 2031 use no slot", () => {
    const s = timed(
      "2028-02-29T09:00:00.000Z",
      "2028-02-29T10:00:00.000Z",
      counted(rule("yearly"), 2),
    );
    expect(
      run(s, range("2028-01-01T00:00:00.000Z", "2037-01-01T00:00:00.000Z")),
    ).toStrictEqual([london("2028-02-29", false), london("2032-02-29", false)]);
  });

  it("the count includes occurrences before the view: monthly on the 31st from 31 January 2026, 4 times, viewed from 1 April, is 31 May and 31 July only", () => {
    const s = timed(
      "2026-01-31T09:00:00.000Z",
      "2026-01-31T10:00:00.000Z",
      counted(rule(MONTHLY), 4),
    );
    expect(
      run(s, range("2026-04-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z")),
    ).toStrictEqual([london("2026-05-31", true), london("2026-07-31", true)]);
  });

  it("AC-2: a cancelled monthly occurrence still uses its slot: monthly on the 31st from 31 January 2026, 4 times, 31 March cancelled, is 31 January, 31 May, 31 July, and not 31 August", () => {
    const s = timed(
      "2026-01-31T09:00:00.000Z",
      "2026-01-31T10:00:00.000Z",
      counted(rule(MONTHLY), 4),
    );
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"), [
        override("2026-03-31", { cancelled: true }),
      ]),
    ).toStrictEqual([
      london("2026-01-31", false),
      london("2026-05-31", true),
      london("2026-07-31", true),
    ]);
  });
});

describe("CAL-129: a dated all-day series is counted by its dates (Block 2)", () => {
  it("dated 12 October 2026, Monday and Thursday, 4 times: 12, 15, 19, 22 October and nothing after", () => {
    const s = datedSeries(
      "2026-10-12",
      "2026-10-12",
      counted(weekdays([1, 4]), 4),
    );
    expect(run(s, OCT_2026_TO_FEB_2027())).toStrictEqual([
      datedAt("2026-10-12", "2026-10-12"),
      datedAt("2026-10-15", "2026-10-15"),
      datedAt("2026-10-19", "2026-10-19"),
      datedAt("2026-10-22", "2026-10-22"),
    ]);
  });

  it("dated 31 January 2026, monthly, 3 times: 31 January, 31 March, 31 May", () => {
    const s = datedSeries(
      "2026-01-31",
      "2026-01-31",
      counted(rule(MONTHLY), 3),
    );
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z")),
    ).toStrictEqual([
      datedAt("2026-01-31", "2026-01-31"),
      datedAt("2026-03-31", "2026-03-31"),
      datedAt("2026-05-31", "2026-05-31"),
    ]);
  });

  it("the count is from the series start, not from the range: dated 12 October 2026, Monday and Thursday, 4 times, viewed from 16 October, is 19 and 22 October only", () => {
    const s = datedSeries(
      "2026-10-12",
      "2026-10-12",
      counted(weekdays([1, 4]), 4),
    );
    expect(
      run(s, range("2026-10-16T00:00:00.000Z", "2027-02-01T00:00:00.000Z")),
    ).toStrictEqual([
      datedAt("2026-10-19", "2026-10-19"),
      datedAt("2026-10-22", "2026-10-22"),
    ]);
  });

  it("the count includes occurrences before the view: dated 31 January 2026, monthly, 3 times, viewed from 1 April, is 31 May only", () => {
    const s = datedSeries(
      "2026-01-31",
      "2026-01-31",
      counted(rule(MONTHLY), 3),
    );
    expect(
      run(s, range("2026-04-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z")),
    ).toStrictEqual([datedAt("2026-05-31", "2026-05-31")]);
  });

  it("AC-2: a cancelled dated occurrence still uses its slot: dated 31 January 2026, monthly, 3 times, 31 March cancelled, is 31 January and 31 May, and not 31 July", () => {
    const s = datedSeries(
      "2026-01-31",
      "2026-01-31",
      counted(rule(MONTHLY), 3),
    );
    expect(
      run(s, range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"), [
        override("2026-03-31", { cancelled: true }),
      ]),
    ).toStrictEqual([
      datedAt("2026-01-31", "2026-01-31"),
      datedAt("2026-05-31", "2026-05-31"),
    ]);
  });
});

describe("CAL-129: the count is taken before overrides and never sees them (Block 3, AC-2, AC-3)", () => {
  it("AC-2: W10 with 26 October cancelled is exactly nine, the last still 14 December, and 21 December does not appear to make up ten", () => {
    expect(
      run(w10(), OCT_2026_TO_FEB_2027(), [
        override("2026-10-26", { cancelled: true }),
      ]),
    ).toStrictEqual(W10_ALL().filter((o) => o.occurrenceDate !== "2026-10-26"));
  });

  it("AC-3: W10 with 26 October moved to 28 October 14:00-15:00Z is exactly ten, the third keeping occurrenceDate 26 October, in generated order", () => {
    const want = W10_ALL();
    want[2] = timedAt(
      "2026-10-26",
      "2026-10-28T14:00:00.000Z",
      "2026-10-28T15:00:00.000Z",
    );
    expect(
      run(w10(), OCT_2026_TO_FEB_2027(), [
        override("2026-10-26", {
          startsAt: at("2026-10-28T14:00:00.000Z"),
          endsAt: at("2026-10-28T15:00:00.000Z"),
        }),
      ]),
    ).toStrictEqual(want);
  });

  it("the tenth moved later, to 30 December 09:00-10:00Z, still shows and is still the last: ten, and nothing on 21 December", () => {
    const want = W10_ALL();
    want[9] = timedAt(
      "2026-12-14",
      "2026-12-30T09:00:00.000Z",
      "2026-12-30T10:00:00.000Z",
    );
    expect(
      run(w10(), OCT_2026_TO_FEB_2027(), [
        override("2026-12-14", {
          startsAt: at("2026-12-30T09:00:00.000Z"),
          endsAt: at("2026-12-30T10:00:00.000Z"),
        }),
      ]),
    ).toStrictEqual(want);
  });

  it("an override keyed to 21 December, the eleventh date, does nothing: W10's ten, unchanged", () => {
    expect(
      run(w10(), OCT_2026_TO_FEB_2027(), [
        override("2026-12-21", { title: "Back again" }),
      ]),
    ).toStrictEqual(W10_ALL());
  });
});

describe("CAL-129: until and count together end at whichever comes first, and nothing throws (Block 4, AC-5)", () => {
  // [until, how many of W10's ten pass it]: date first, count first, both on
  // the tenth (until is inclusive), the day before the tenth.
  const untilRows: [string, number][] = [
    ["2026-11-09", 5],
    ["2027-06-30", 10],
    ["2026-12-14", 10],
    ["2026-12-13", 9],
  ];

  it.each(untilRows)(
    "AC-5: W10 with until %s is exactly the first %i of W10's ten",
    (until, n) => {
      expect(run(w10(until), OCT_2026_TO_FEB_2027())).toStrictEqual(
        W10_ALL().slice(0, n),
      );
    },
  );

  it.each(untilRows)("AC-5: W10 with until %s does not throw", (until) => {
    expect(() => expand(w10(until), [], OCT_2026_TO_FEB_2027())).not.toThrow();
  });
});

describe("CAL-129: a count that is not a whole number from 1 to 999 throws a RangeError (Block 4, PO decision 2)", () => {
  const bad: [string, number][] = [
    ["0", 0],
    ["-1", -1],
    ["1000", 1000],
    ["1.5", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ['the string "10"', "10" as unknown as number],
  ];

  it.each(bad)(
    "count %s on a timed weekly series throws RangeError",
    (_label, count) => {
      const s = timed(...MON_12_OCT, counted(rule("weekly"), count));
      expect(() => expand(s, [], OCT_2026_TO_FEB_2027())).toThrow(RangeError);
    },
  );

  it.each(bad)(
    "count %s throws before generating anything: over a range wholly before the series too",
    (_label, count) => {
      const s = timed(...MON_12_OCT, counted(weekdays([1, 4]), count));
      expect(() =>
        expand(
          s,
          [],
          range("2025-01-01T00:00:00.000Z", "2025-02-01T00:00:00.000Z"),
        ),
      ).toThrow(RangeError);
    },
  );

  it.each(bad)(
    "count %s on a timed monthly series throws RangeError",
    (_label, count) => {
      const s = timed(
        "2026-01-31T09:00:00.000Z",
        "2026-01-31T10:00:00.000Z",
        counted(rule(MONTHLY), count),
      );
      expect(() =>
        expand(
          s,
          [],
          range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
        ),
      ).toThrow(RangeError);
    },
  );

  it.each(bad)(
    "count %s on a dated all-day series throws RangeError",
    (_label, count) => {
      const s = datedSeries(
        "2026-10-12",
        "2026-10-12",
        counted(weekdays([1, 4]), count),
      );
      expect(() => expand(s, [], OCT_2026_TO_FEB_2027())).toThrow(RangeError);
    },
  );

  it("count 1 is accepted, and read: a daily series with count 1 over its first week is its start alone", () => {
    const s = timed(
      "2026-11-10T09:00:00.000Z",
      "2026-11-10T09:15:00.000Z",
      counted(rule("daily"), 1),
    );
    expect(
      run(s, range("2026-11-10T00:00:00.000Z", "2026-11-17T00:00:00.000Z")),
    ).toStrictEqual([
      timedAt(
        "2026-11-10",
        "2026-11-10T09:00:00.000Z",
        "2026-11-10T09:15:00.000Z",
      ),
    ]);
  });

  it("count 999 is accepted, and read: a daily New York series from 15 January 2026 gives its 999th, 9 October 2028, and no 1,000th", () => {
    const s = timed(
      "2026-01-15T15:00:00.000Z",
      "2026-01-15T16:00:00.000Z",
      counted(rule("daily", undefined, { tz: NEW_YORK }), 999),
    );
    expect(
      run(s, range("2028-10-07T00:00:00.000Z", "2028-10-21T00:00:00.000Z")),
    ).toStrictEqual(
      ["2028-10-07", "2028-10-08", "2028-10-09"].map((d) =>
        timedAt(d, `${d}T14:00:00.000Z`, `${d}T15:00:00.000Z`),
      ),
    );
  });
});

describe("CAL-129: far from the start (Block 5, AC-1 'any range')", () => {
  it("every 2 weeks on Monday and Thursday, 999 times, from 12 October 2026: 13, 16 and 27 November 2045 (09:00Z), not Thursday 30 November, the 1,000th", () => {
    const s = timed(...MON_12_OCT, counted(weekdays([1, 4], 2), 999));
    expect(
      run(s, range("2045-11-10T00:00:00.000Z", "2045-12-15T00:00:00.000Z")),
    ).toStrictEqual([
      london("2045-11-13", false),
      london("2045-11-16", false),
      london("2045-11-27", false),
    ]);
  });

  it("the last occurrence straddling the range start is returned: a 50-hour weekly series, 3 times, over 27 October to 10 November gives exactly the third, 26 October 09:00Z to 28 October 11:00Z, and not 2 November", () => {
    const s = timed(
      "2026-10-12T08:00:00.000Z",
      "2026-10-14T10:00:00.000Z",
      counted(rule("weekly"), 3),
    );
    expect(
      run(s, range("2026-10-27T00:00:00.000Z", "2026-11-10T00:00:00.000Z")),
    ).toStrictEqual([
      timedAt(
        "2026-10-26",
        "2026-10-26T09:00:00.000Z",
        "2026-10-28T11:00:00.000Z",
      ),
    ]);
  });

  // PO decision 4. Settled: CAL-127's series and range, one untimed warm-up,
  // the median of nine, 5 ms; not to be tuned. The result is asserted first,
  // so it never passes for being fast and wrong (today's expander ignores
  // count and gives 31 occurrences).
  it("a month seven years after a daily New York series of 999 ended returns exactly [], in a median of under 5 ms over nine calls, after one warm-up", () => {
    const s = timed(
      "2026-01-15T15:00:00.000Z",
      "2026-01-15T16:00:00.000Z",
      counted(rule("daily", undefined, { tz: NEW_YORK }), 999),
    );
    const r = range("2036-01-01T00:00:00.000Z", "2036-02-01T00:00:00.000Z");
    // Warm-up, and the instrument: the timed call is the same call.
    expect(run(s, r)).toStrictEqual([]);
    const ms: number[] = [];
    for (let i = 0; i < 9; i++) {
      const t0 = performance.now();
      expand(s, [], r);
      ms.push(performance.now() - t0);
    }
    ms.sort((a, b) => a - b);
    const median = ms[4] ?? Number.POSITIVE_INFINITY;
    expect(
      median,
      `median ${median.toFixed(2)} ms of [${ms.map((x) => x.toFixed(2)).join(", ")}]`,
    ).toBeLessThan(5);
  });
});

describe("CAL-129: the fixture carries the story's own cases (Block 6, AC-6)", () => {
  it("carries a case whose name starts with each of CAL-129 AC-1 to AC-5 and AC-7", () => {
    const missing = ["AC-1", "AC-2", "AC-3", "AC-4", "AC-5", "AC-7"]
      .map((ac) => `CAL-129 ${ac}`)
      .filter((prefix) => !cases.some((c) => c.name.startsWith(prefix)));
    expect(missing).toStrictEqual([]);
  });
});
