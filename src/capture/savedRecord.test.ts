import { describe, expect, it } from "vitest";
import type { Proposal } from "../../shared/captureSchema";
import type { EventFormValue } from "../domain/eventForm";
import { type SavedFields, savedFields, savedRecord } from "./savedRecord";

// CAL-153 Contract, Block 4 (AC-2, AC-3, AC-5). Pure. SETTLED: every expected
// value is read out of Block 4's table and written by hand: a field the owner
// did not change is the proposal's own value, verbatim; a changed one is
// written the way the capture function writes that field (a wall time with no
// offset, an all-day date, a kind by its stored name).
//
// AC-2 and AC-3 are each other's negative controls, so each lives in its own
// describe: a builder that echoes the proposal passes all of AC-3 and must
// fail AC-2; one that always converts the form back passes all of AC-2 and
// must fail AC-3. So AC-3 is built on LOSSY, text the form cannot give back
// (no seconds, an offset, another case, a trailing space), and AC-2 on PLAIN,
// text it can. The one describe that mixes them fails under both builders.
//
// `shown` is written out as the form shows either of them on a device in Rome; the
// builder reads neither a clock nor a zone, so these hold in every zone.

/** Written as the prompt asks: the form gives back this exact text. */
const PLAIN: Proposal = {
  title: "Dinner at Lupa",
  startsAt: "2026-11-03T19:30:00",
  endsAt: "2026-11-03T21:00:00",
  allDay: false,
  location: "Lupa, Via Roma 1",
  kindName: "Dining",
};

/** The same event in text that does not survive the form and back. */
const LOSSY: Proposal = {
  title: "Dinner at Lupa ",
  startsAt: "2026-11-03T19:30",
  endsAt: "2026-11-03T21:00:00+01:00",
  allDay: false,
  location: "Lupa, Via Roma 1 ",
  kindName: "dINING",
};

const SHOWN: EventFormValue = {
  title: "Dinner at Lupa",
  kindId: "kind-dining",
  allDay: false,
  startDate: "2026-11-03",
  startTime: "19:30",
  endDate: "2026-11-03",
  endTime: "21:00",
  location: "Lupa, Via Roma 1",
  notes: "",
  repeat: "none",
  repeatEnds: "never",
  repeatUntil: "",
  startTz: "Europe/Rome",
  endTz: "Europe/Rome",
  from: "",
};

/** What the form shows for LOSSY where it differs from SHOWN. */
const LOSSY_SHOWN: Partial<EventFormValue> = {
  title: "Dinner at Lupa ",
  location: "Lupa, Via Roma 1 ",
};

/** An all-day trip whose last day is 5 November. */
const TRIP: Proposal = {
  title: "Lisbon",
  startsAt: "2026-11-03",
  endsAt: "2026-11-05",
  allDay: true,
  location: null,
  kindName: "Travel",
};
const TRIP_SHOWN: EventFormValue = {
  ...SHOWN,
  title: "Lisbon",
  kindId: "kind-travel",
  allDay: true,
  startTime: "09:00",
  endDate: "2026-11-05",
  endTime: "10:00",
  location: "",
};

/** The entry for PLAIN after `edits`, saved with the stored kind "Dining". */
function recorded(
  edits: Partial<EventFormValue> = {},
  over: {
    proposal?: Partial<Proposal>;
    shown?: Partial<EventFormValue>;
    kindName?: string;
  } = {},
): SavedFields {
  const shown = { ...SHOWN, ...over.shown };
  return savedFields({
    proposal: { ...PLAIN, ...over.proposal },
    shown,
    saved: { ...shown, ...edits },
    kindName: over.kindName ?? "Dining",
  });
}

/** The entry for LOSSY after `edits`, saved with the stored kind "Dining". */
const recordedLossy: typeof recorded = (edits = {}, over = {}) =>
  recorded(edits, {
    proposal: { ...LOSSY, ...over.proposal },
    shown: { ...LOSSY_SHOWN, ...over.shown },
    kindName: over.kindName,
  });

/** The entry for TRIP after `edits`. */
function recordedTrip(edits: Partial<EventFormValue> = {}): SavedFields {
  return savedFields({
    proposal: TRIP,
    shown: TRIP_SHOWN,
    saved: { ...TRIP_SHOWN, ...edits },
    kindName: "Travel",
  });
}

describe("CAL-153 AC-3: a proposal saved unchanged is recorded as the proposal, verbatim", () => {
  it("a start without seconds, an end with an offset, trailing spaces and a kind in another case all come back exactly", () => {
    expect(recordedLossy()).toStrictEqual({
      title: "Dinner at Lupa ",
      startsAt: "2026-11-03T19:30",
      endsAt: "2026-11-03T21:00:00+01:00",
      allDay: false,
      location: "Lupa, Via Roma 1 ",
      kindName: "dINING",
    });
  });

  it("an all-day proposal comes back with its two dates", () => {
    expect(recordedTrip()).toStrictEqual(TRIP);
  });

  it("a proposal with no end, shown with the hour the form assumes, records no end", () => {
    expect(
      recordedLossy(
        {},
        { proposal: { endsAt: null }, shown: { endTime: "20:30" } },
      ),
    ).toStrictEqual({ ...LOSSY, endsAt: null });
  });

  it("a proposal with no end, shown empty and left empty, records no end", () => {
    expect(
      recordedLossy(
        {},
        { proposal: { endsAt: null }, shown: { endDate: "", endTime: "" } },
      ),
    ).toStrictEqual({ ...LOSSY, endsAt: null });
  });

  it('a proposal with no location records null, not ""', () => {
    expect(
      recordedLossy(
        {},
        { proposal: { location: null }, shown: { location: "" } },
      ),
    ).toStrictEqual({ ...LOSSY, location: null });
  });

  it("the kind is the same when the names match after trim and lower-case on both sides", () => {
    expect(
      recordedLossy(
        {},
        { proposal: { kindName: "  dining" }, kindName: "Dining " },
      ),
    ).toStrictEqual({ ...LOSSY, kindName: "  dining" });
  });

  it("the form's kind id is not read: a kind that was not looked up yet when the form was first shown is still unchanged", () => {
    expect(
      recordedLossy({ kindId: "kind-dining" }, { shown: { kindId: null } }),
    ).toStrictEqual(LOSSY);
  });

  it("notes, repeat, From and the zones are not part of the record: changing them changes nothing in it", () => {
    expect(
      recordedLossy({
        notes: "Window table",
        repeat: "weekly",
        repeatEnds: "on",
        repeatUntil: "2026-12-01",
        from: "Rome",
        startTz: "America/Los_Angeles",
        endTz: "America/New_York",
      }),
    ).toStrictEqual(LOSSY);
  });

  it("while the event stays all day, the hidden times are not a change", () => {
    expect(
      recordedTrip({ startTime: "11:00", endTime: "12:00" }),
    ).toStrictEqual(TRIP);
  });
});

describe("CAL-153 AC-2: what the owner changed is recorded as saved, in the proposal's vocabulary", () => {
  it("kind and title changed: the entry has the new title and the new kind's name, and the proposal's own fields elsewhere", () => {
    expect(
      recorded(
        { title: "Dinner with Sam", kindId: "kind-gym" },
        { kindName: "Gym" },
      ),
    ).toStrictEqual({
      title: "Dinner with Sam",
      startsAt: "2026-11-03T19:30:00",
      endsAt: "2026-11-03T21:00:00",
      allDay: false,
      location: "Lupa, Via Roma 1",
      kindName: "Gym",
    });
  });

  it("the proposal and the two form values passed in are not modified", () => {
    const input = {
      proposal: { ...PLAIN },
      shown: { ...SHOWN },
      saved: { ...SHOWN, title: "Dinner with Sam", kindId: "kind-gym" },
      kindName: "Gym",
    };
    const before = structuredClone(input);
    expect(savedFields(input).title).toBe("Dinner with Sam");
    expect(input).toStrictEqual(before);
  });

  it("a changed title is recorded as typed, spaces included", () => {
    expect(recorded({ title: " Dinner  with Sam " })).toStrictEqual({
      ...PLAIN,
      title: " Dinner  with Sam ",
    });
  });

  it("the picked kind is recorded by its stored name, spaces and case as stored", () => {
    expect(recorded({}, { kindName: " Night Out" })).toStrictEqual({
      ...PLAIN,
      kindName: " Night Out",
    });
  });

  it.each([
    ["had no kind", null],
    ["named a kind that is not a live one", "Opera"],
  ])(
    "a proposal that %s records the kind the owner picked",
    (_label, proposed) => {
      expect(
        recorded(
          { kindId: "kind-dining" },
          { proposal: { kindName: proposed }, shown: { kindId: null } },
        ),
      ).toStrictEqual({ ...PLAIN, kindName: "Dining" });
    },
  );

  it("a changed location is recorded as typed", () => {
    expect(recorded({ location: "Lupa, Via Appia 9" })).toStrictEqual({
      ...PLAIN,
      location: "Lupa, Via Appia 9",
    });
  });

  it.each([
    ["emptied", ""],
    ["left as spaces only", "   "],
  ])("a location the owner %s is recorded as null", (_label, location) => {
    expect(recorded({ location })).toStrictEqual({
      ...PLAIN,
      location: null,
    });
  });

  it("a changed start time is the wall time as typed, with seconds, no offset and no Z; the end is as proposed", () => {
    expect(recorded({ startTime: "18:05" })).toStrictEqual({
      ...PLAIN,
      startsAt: "2026-11-03T18:05:00",
    });
  });

  it("a changed start date alone is a changed start", () => {
    expect(recorded({ startDate: "2026-11-02" })).toStrictEqual({
      ...PLAIN,
      startsAt: "2026-11-02T19:30:00",
    });
  });

  it("a changed end time is recorded the same way, and the start is as proposed", () => {
    expect(recorded({ endTime: "22:15" })).toStrictEqual({
      ...PLAIN,
      endsAt: "2026-11-03T22:15:00",
    });
  });

  it("a changed end date alone is a changed end", () => {
    expect(recorded({ endDate: "2026-11-04" })).toStrictEqual({
      ...PLAIN,
      endsAt: "2026-11-04T21:00:00",
    });
  });

  it("a changed time is not converted by the form's zones", () => {
    expect(
      recorded({
        startTime: "18:05",
        endTime: "22:15",
        startTz: "America/Los_Angeles",
        endTz: "Asia/Tokyo",
      }),
    ).toStrictEqual({
      ...PLAIN,
      startsAt: "2026-11-03T18:05:00",
      endsAt: "2026-11-03T22:15:00",
    });
  });

  it("an end the form moved because the owner moved the start is a change, even where the proposal had none", () => {
    expect(
      recorded(
        { startTime: "20:00", endTime: "21:00" },
        { proposal: { endsAt: null }, shown: { endTime: "20:30" } },
      ),
    ).toStrictEqual({
      ...PLAIN,
      startsAt: "2026-11-03T20:00:00",
      endsAt: "2026-11-03T21:00:00",
    });
  });

  it("an end the owner emptied is recorded as null", () => {
    expect(recorded({ endDate: "", endTime: "" })).toStrictEqual({
      ...PLAIN,
      endsAt: null,
    });
  });

  it("an all-day start and end moved are two dates, the end being the last day included", () => {
    expect(
      recordedTrip({ startDate: "2026-11-04", endDate: "2026-11-07" }),
    ).toStrictEqual({
      ...TRIP,
      startsAt: "2026-11-04",
      endsAt: "2026-11-07",
    });
  });

  it("an all-day end the owner emptied is recorded as null", () => {
    expect(recordedTrip({ endDate: "" })).toStrictEqual({
      ...TRIP,
      endsAt: null,
    });
  });

  it("all day switched on: both ends become dates", () => {
    expect(recorded({ allDay: true })).toStrictEqual({
      ...PLAIN,
      allDay: true,
      startsAt: "2026-11-03",
      endsAt: "2026-11-03",
    });
  });

  it("all day switched on with the end left empty: the start is a date and there is still no end", () => {
    expect(
      recorded(
        { allDay: true },
        { proposal: { endsAt: null }, shown: { endDate: "", endTime: "" } },
      ),
    ).toStrictEqual({
      ...PLAIN,
      allDay: true,
      startsAt: "2026-11-03",
      endsAt: null,
    });
  });

  it("all day switched off: both ends become wall times", () => {
    expect(recordedTrip({ allDay: false })).toStrictEqual({
      ...TRIP,
      allDay: false,
      startsAt: "2026-11-03T09:00:00",
      endsAt: "2026-11-05T10:00:00",
    });
  });
});

describe("CAL-153 AC-2 with AC-3: a change to one field leaves the others in the proposal's own text", () => {
  it("kind and title changed: the start, the end and the location come back verbatim", () => {
    expect(
      recordedLossy(
        { title: "Dinner with Sam", kindId: "kind-gym" },
        { kindName: "Gym" },
      ),
    ).toStrictEqual({ ...LOSSY, title: "Dinner with Sam", kindName: "Gym" });
  });

  it("only the start changed: the end keeps its offset, and only the end changed: the start keeps its missing seconds", () => {
    expect(recordedLossy({ startTime: "18:05" })).toStrictEqual({
      ...LOSSY,
      startsAt: "2026-11-03T18:05:00",
    });
    expect(recordedLossy({ endTime: "22:15" })).toStrictEqual({
      ...LOSSY,
      endsAt: "2026-11-03T22:15:00",
    });
  });

  it("a trailing space removed from the title is a change to the title alone", () => {
    expect(recordedLossy({ title: "Dinner at Lupa" })).toStrictEqual({
      ...LOSSY,
      title: "Dinner at Lupa",
    });
  });
});

// R-3: Block 4 as amended 2026-12-29. A reply can list a field in `missing`
// and give it a value all the same; the review then shows it blank.
describe("CAL-153 R-3: a field shown blank and left blank is recorded as null, not as a value the owner never saw", () => {
  const BLANK_END: Partial<EventFormValue> = { endDate: "", endTime: "" };

  it("a location the proposal has but the review showed blank", () => {
    expect(recorded({}, { shown: { location: "" } })).toStrictEqual({
      ...PLAIN,
      location: null,
    });
  });

  it.each<[string, Partial<Proposal>]>([
    ["timed", {}],
    ["all day", { allDay: true, startsAt: "2026-11-03", endsAt: "2026-11-05" }],
  ])(
    "an end the proposal has but the review showed blank, %s",
    (_label, proposal) => {
      const allDay = proposal.allDay ?? false;
      expect(
        recorded({}, { proposal, shown: { ...BLANK_END, allDay } }),
      ).toStrictEqual({ ...PLAIN, ...proposal, endsAt: null });
    },
  );

  // The boundary: a value that is itself blank makes no false difference.
  it.each([null, "", "   "])(
    "a proposal whose own location is %j is recorded verbatim",
    (location) => {
      expect(
        recorded({}, { proposal: { location }, shown: { location: "" } }),
      ).toStrictEqual({ ...PLAIN, location });
    },
  );

  it.each([null, "", "   "])(
    "a proposal whose own end is %j is recorded verbatim",
    (endsAt) => {
      expect(
        recorded({}, { proposal: { endsAt }, shown: BLANK_END }),
      ).toStrictEqual({ ...PLAIN, endsAt });
    },
  );

  it("shown blank but filled in by the owner: what they typed is recorded", () => {
    expect(
      recorded(
        {
          location: "Lupa, Via Appia 9",
          endDate: "2026-11-03",
          endTime: "22:15",
        },
        { shown: { ...BLANK_END, location: "" } },
      ),
    ).toStrictEqual({
      ...PLAIN,
      location: "Lupa, Via Appia 9",
      endsAt: "2026-11-03T22:15:00",
    });
  });
});

describe("CAL-153 AC-5: the record has one entry per proposal, in the proposals' order", () => {
  const A: SavedFields = PLAIN;
  const B: SavedFields = TRIP;

  it("three proposals, the first saved: its fields, then null and null", () => {
    expect(savedRecord(3, new Map([[0, A]]))).toStrictEqual([A, null, null]);
  });

  it("three proposals, the second saved: null, its fields, null", () => {
    expect(savedRecord(3, new Map([[1, B]]))).toStrictEqual([null, B, null]);
  });

  it("the entries stand in the proposals' order, not the order they were saved in", () => {
    expect(
      savedRecord(
        3,
        new Map([
          [2, B],
          [0, A],
        ]),
      ),
    ).toStrictEqual([A, null, B]);
  });

  it("one proposal, saved, is a list of one", () => {
    expect(savedRecord(1, new Map([[0, A]]))).toStrictEqual([A]);
  });

  it("nothing saved is a list of nulls, not null and not empty", () => {
    expect(savedRecord(1, new Map())).toStrictEqual([null]);
    expect(savedRecord(2, new Map())).toStrictEqual([null, null]);
  });

  it("an entry for a proposal that does not exist is not written", () => {
    expect(
      savedRecord(
        2,
        new Map([
          [1, A],
          [2, B],
          [-1, B],
        ]),
      ),
    ).toStrictEqual([null, A]);
  });
});
