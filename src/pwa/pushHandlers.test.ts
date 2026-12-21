import { describe, expect, test, vi } from "vitest";
import {
  type ClientsLike,
  type NotificationTarget,
  openReminder,
  parseReminderPayload,
  pushData,
  type ReminderPayload,
  reminderBody,
  reminderUrl,
  showReminder,
  type WindowClientLike,
} from "./pushHandlers";

// CAL-028 Contract Block 5 (AC-6): the worker's push handlers as plain
// functions. Settled values worked by hand in the Contract and re-measured with
// Node's Intl (2026-11-03): 2026-11-03T05:30:00Z is 05:30 on 2026-11-03 in
// Europe/London and 23:30 on 2026-11-02 in America/Chicago (UTC-6 on that
// date). The Chicago case is the day-boundary control: a reminderUrl that took
// the date from the UTC fields would answer 2026-11-03 there.

const LONDON = "Europe/London";
const CHICAGO = "America/Chicago";
const DOT = "·";

const PAYLOAD: ReminderPayload = {
  eventId: "evt-1",
  title: "Dentist",
  startsAt: "2026-11-03T05:30:00Z",
  allDay: false,
  location: "12 High Street",
};

describe("pushData reads the push event's JSON", () => {
  test("absent data is null", () => {
    expect(pushData(null)).toBeNull();
    expect(pushData(undefined)).toBeNull();
  });

  test("data whose json() answers is that value", () => {
    expect(pushData({ json: () => ({ eventId: "evt-1" }) })).toEqual({
      eventId: "evt-1",
    });
  });

  test("data whose json() throws (a non-JSON push) is null, not a throw", () => {
    expect(
      pushData({
        json: () => {
          throw new SyntaxError("Unexpected token");
        },
      }),
    ).toBeNull();
  });
});

describe("parseReminderPayload accepts exactly the five-field payload", () => {
  test("a full payload is returned with its five fields", () => {
    expect(parseReminderPayload({ ...PAYLOAD })).toEqual(PAYLOAD);
  });

  test("a null location is kept as null", () => {
    expect(parseReminderPayload({ ...PAYLOAD, location: null })).toEqual({
      ...PAYLOAD,
      location: null,
    });
  });

  test("an absent location counts as null", () => {
    const { location: _omit, ...rest } = PAYLOAD;
    expect(parseReminderPayload(rest)).toEqual({ ...PAYLOAD, location: null });
  });

  test("an all-day payload is accepted", () => {
    expect(parseReminderPayload({ ...PAYLOAD, allDay: true })?.allDay).toBe(
      true,
    );
  });

  test.each<[string, unknown]>([
    ["null", null],
    ["undefined", undefined],
    ["a string", JSON.stringify(PAYLOAD)],
    ["a number", 5],
    ["an array", [PAYLOAD]],
    ["no eventId", { ...PAYLOAD, eventId: undefined }],
    ["an empty eventId", { ...PAYLOAD, eventId: "" }],
    ["a numeric eventId", { ...PAYLOAD, eventId: 7 }],
    ["no title", { ...PAYLOAD, title: undefined }],
    ["an empty title", { ...PAYLOAD, title: "" }],
    ["a numeric title", { ...PAYLOAD, title: 1 }],
    ["no startsAt", { ...PAYLOAD, startsAt: undefined }],
    ["an unparseable startsAt", { ...PAYLOAD, startsAt: "tomorrow-ish" }],
    ["a numeric startsAt", { ...PAYLOAD, startsAt: 1_793_000_000_000 }],
    ["no allDay", { ...PAYLOAD, allDay: undefined }],
    ["a string allDay", { ...PAYLOAD, allDay: "false" }],
    ["a numeric location", { ...PAYLOAD, location: 12 }],
    ["an object location", { ...PAYLOAD, location: { street: "High" } }],
  ])("%s is rejected (null)", (_label, data) => {
    expect(parseReminderPayload(data)).toBeNull();
  });
});

describe("reminderBody is the start time in the device's zone, then the location", () => {
  test(`in ${LONDON}: "05:30 ${DOT} 12 High Street"`, () => {
    expect(reminderBody(PAYLOAD, LONDON)).toBe("05:30 · 12 High Street");
  });

  test(`in ${CHICAGO}: "23:30 ${DOT} 12 High Street" (the previous evening)`, () => {
    expect(reminderBody(PAYLOAD, CHICAGO)).toBe("23:30 · 12 High Street");
  });

  test("the separator is a middle dot U+00B7 with a space either side", () => {
    const body = reminderBody(PAYLOAD, LONDON);
    expect(body.slice(5, 8)).toBe(" · ");
    expect(body.codePointAt(6)).toBe(0x00b7);
  });

  test("no location is the time alone", () => {
    expect(reminderBody({ ...PAYLOAD, location: null }, LONDON)).toBe("05:30");
  });

  test("an empty location is the time alone, with no dangling separator", () => {
    expect(reminderBody({ ...PAYLOAD, location: "" }, LONDON)).toBe("05:30");
  });

  test("the hour is 24-hour and zero-padded: a minute past midnight is 00:05, not 24:05 or 12:05 am", () => {
    const p = { ...PAYLOAD, startsAt: "2026-11-03T00:05:00Z", location: null };
    expect(reminderBody(p, LONDON)).toBe("00:05");
  });

  test('an all-day reminder is "All day", without the location', () => {
    expect(reminderBody({ ...PAYLOAD, allDay: true }, LONDON)).toBe("All day");
    expect(reminderBody({ ...PAYLOAD, allDay: true }, CHICAGO)).toBe("All day");
  });

  test("without a zone it formats in the device's own zone", () => {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(reminderBody(PAYLOAD)).toBe(reminderBody(PAYLOAD, local));
  });
});

describe("reminderUrl opens the event's day in the device's zone", () => {
  test(`in ${LONDON}: /day/2026-11-03?event=evt-1`, () => {
    expect(reminderUrl(PAYLOAD, LONDON)).toBe("/day/2026-11-03?event=evt-1");
  });

  test(`in ${CHICAGO}: /day/2026-11-02?event=evt-1 (the UTC date would be wrong)`, () => {
    expect(reminderUrl(PAYLOAD, CHICAGO)).toBe("/day/2026-11-02?event=evt-1");
  });

  test("the eventId is URL-encoded", () => {
    expect(reminderUrl({ ...PAYLOAD, eventId: "a b&c/d?e" }, LONDON)).toBe(
      `/day/2026-11-03?event=${encodeURIComponent("a b&c/d?e")}`,
    );
    expect(reminderUrl({ ...PAYLOAD, eventId: "a b&c/d?e" }, LONDON)).toBe(
      "/day/2026-11-03?event=a%20b%26c%2Fd%3Fe",
    );
  });

  test("without a zone it uses the device's own zone", () => {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(reminderUrl(PAYLOAD)).toBe(reminderUrl(PAYLOAD, local));
  });
});

function fakeTarget() {
  const showNotification = vi.fn<NotificationTarget["showNotification"]>(
    async () => {},
  );
  const target: NotificationTarget = { showNotification };
  return { target, showNotification };
}

describe("showReminder shows one notification per valid payload", () => {
  test("calls showNotification(title, {body, data: {url}, tag: eventId}) exactly once", async () => {
    const { target, showNotification } = fakeTarget();
    await showReminder(target, { ...PAYLOAD });
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith("Dentist", {
      body: reminderBody(PAYLOAD),
      data: { url: reminderUrl(PAYLOAD) },
      tag: "evt-1",
    });
  });

  test("waits for showNotification to settle before resolving", async () => {
    let settled = false;
    const target: NotificationTarget = {
      showNotification: () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            settled = true;
            resolve();
          }, 0),
        ),
    };
    await showReminder(target, { ...PAYLOAD });
    expect(settled).toBe(true);
  });

  test.each<[string, unknown]>([
    ["null data", null],
    ["a payload with no title", { ...PAYLOAD, title: "" }],
    ["a bare string", "Dentist at 05:30"],
  ])("%s shows nothing and resolves", async (_label, data) => {
    const { target, showNotification } = fakeTarget();
    await expect(showReminder(target, data)).resolves.toBeUndefined();
    expect(showNotification).not.toHaveBeenCalled();
  });
});

const URL_ = "/day/2026-11-03?event=evt-1";

function fakeClients(windowCount: number) {
  const timeline: string[] = [];
  const later = (label: string) =>
    new Promise<unknown>((resolve) =>
      setTimeout(() => {
        timeline.push(`${label} settled`);
        resolve(undefined);
      }, 0),
    );
  const windows = Array.from({ length: windowCount }, (_, i) => {
    const focus = vi.fn<WindowClientLike["focus"]>(() => {
      timeline.push(`focus ${i}`);
      return later(`focus ${i}`);
    });
    const navigate = vi.fn<WindowClientLike["navigate"]>((url: string) => {
      timeline.push(`navigate ${i} ${url}`);
      return later(`navigate ${i}`);
    });
    return { focus, navigate };
  });
  const matchAll = vi.fn<ClientsLike["matchAll"]>(async () => windows);
  const openWindow = vi.fn<ClientsLike["openWindow"]>((url: string) => {
    timeline.push(`openWindow ${url}`);
    return later("openWindow");
  });
  const clients: ClientsLike = { matchAll, openWindow };
  return { clients, windows, matchAll, openWindow, timeline };
}

describe("openReminder focuses an open window or opens a new one", () => {
  test("asks for every window client, controlled or not", async () => {
    const fake = fakeClients(1);
    await openReminder(fake.clients, URL_);
    expect(fake.matchAll).toHaveBeenCalledTimes(1);
    expect(fake.matchAll).toHaveBeenCalledWith({
      type: "window",
      includeUncontrolled: true,
    });
  });

  test("with open windows: the FIRST is focused, then navigated to the url, and no window is opened", async () => {
    const fake = fakeClients(2);
    await openReminder(fake.clients, URL_);
    expect(fake.timeline).toEqual([
      "focus 0",
      "focus 0 settled",
      `navigate 0 ${URL_}`,
      "navigate 0 settled",
    ]);
    expect(fake.windows[1]?.focus).not.toHaveBeenCalled();
    expect(fake.windows[1]?.navigate).not.toHaveBeenCalled();
    expect(fake.openWindow).not.toHaveBeenCalled();
  });

  test("with no open window: a new window is opened at the url", async () => {
    const fake = fakeClients(0);
    await openReminder(fake.clients, URL_);
    expect(fake.openWindow).toHaveBeenCalledTimes(1);
    expect(fake.openWindow).toHaveBeenCalledWith(URL_);
    expect(fake.timeline).toEqual([`openWindow ${URL_}`, "openWindow settled"]);
  });
});

// ================================================================ CAL-125
//
// CAL-125 Contract Block 6 (AC-5, AC-6): the device reads the payload's
// `startTz` and `startDate`. Every body string and URL below is read out of
// Block 6's table, never derived (oracle partition: AC-5 settled, AC-6
// mechanical). Two rows were added beside the table for a device EAST of UTC,
// because CI runs in UTC where many wrong readings coincide; their strings
// follow the table's wording and were measured with Node's Intl (24.19.0).
//
// ReminderPayload gains two OPTIONAL keys in GREEN. Until then a fresh literal
// carrying them would be an excess-property error, so the fixtures are typed
// as V2 - the payload with both keys optional - which is assignable to
// ReminderPayload before and after.

type V2 = ReminderPayload & { startTz?: string; startDate?: string };

const LA = "America/Los_Angeles";
const TOKYO = "Asia/Tokyo";

/** The design's own example: 10:05Z is 03:05 in Los Angeles, 19:05 in Tokyo. */
const TIMED: V2 = {
  eventId: "evt-1",
  title: "Flight",
  startsAt: "2026-10-13T10:05:00Z",
  allDay: false,
  location: null,
};

// Restored to the zone NAME in force before, never by deleting TZ, as
// src/domain/eventForm.test.ts's inZone does.
async function inZone<T>(tz: string, fn: () => Promise<T>): Promise<T> {
  const before =
    process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = tz;
  try {
    return await fn();
  } finally {
    process.env.TZ = before;
  }
}

describe("parseReminderPayload keeps a usable startTz and startDate and drops anything else, never rejecting (CAL-125 AC-5, AC-6, Block 6)", () => {
  // MECHANICAL: key presence and absence. toStrictEqual, so a key kept as
  // `undefined` is a failure too ("no startTz or startDate key unless it was
  // kept"). Every case carries one GOOD key beside the bad one, so a parser
  // that keeps nothing (v1) fails each case, not only the keep cases.
  const V1 = { ...PAYLOAD };

  test("a v2 payload with a startTz and a startDate keeps both", () => {
    expect(
      parseReminderPayload({
        ...V1,
        startTz: TOKYO,
        startDate: "2026-12-10",
      }),
    ).toStrictEqual({ ...V1, startTz: TOKYO, startDate: "2026-12-10" });
  });

  test("a startTz alone is kept, and the result has no startDate key", () => {
    const parsed = parseReminderPayload({ ...V1, startTz: TOKYO });
    expect(parsed).toStrictEqual({ ...V1, startTz: TOKYO });
    expect(parsed !== null && "startDate" in parsed).toBe(false);
  });

  test("the zone is kept verbatim, even one this device does not know (reminderBody judges it, not the parser)", () => {
    expect(
      parseReminderPayload({ ...V1, startTz: "Mars/Olympus" }),
    ).toStrictEqual({ ...V1, startTz: "Mars/Olympus" });
  });

  test.each<[string, unknown]>([
    ["null", null],
    ["a number", 20261210],
    ["an empty string", ""],
    ['"10 Dec"', "10 Dec"],
    ["a date with a time", "2026-12-10T00:00:00Z"],
    ["a one-digit month", "2026-1-10"],
  ])(
    "a startDate that is %s is dropped; the startTz beside it is kept and the payload still shows",
    (_label, startDate) => {
      const parsed = parseReminderPayload({ ...V1, startTz: TOKYO, startDate });
      expect(parsed).toStrictEqual({ ...V1, startTz: TOKYO });
      expect(parsed !== null && "startDate" in parsed).toBe(false);
    },
  );

  test.each<[string, unknown]>([
    ["null", null],
    ["a number", 9],
    ["an empty string", ""],
    ["an object", { id: TOKYO }],
  ])(
    "a startTz that is %s is dropped; the startDate beside it is kept and the payload still shows",
    (_label, startTz) => {
      const parsed = parseReminderPayload({
        ...V1,
        startTz,
        startDate: "2026-12-10",
      });
      expect(parsed).toStrictEqual({ ...V1, startDate: "2026-12-10" });
      expect(parsed !== null && "startTz" in parsed).toBe(false);
    },
  );

  test("both keys unusable: the payload is the five v1 fields, not rejected (PASSES ON ARRIVAL - see the handoff's probe)", () => {
    const parsed = parseReminderPayload({ ...V1, startTz: 5, startDate: "" });
    expect(parsed).toStrictEqual(V1);
  });
});

describe("reminderBody restates a foreign zone's time with its city (CAL-125 AC-5, Block 6's table)", () => {
  // SETTLED: the strings are Block 6's table, row for row. Rows marked
  // "v1 reading" are bodies v1 also gives, so they cannot tell the readings
  // apart on their own: they are the controls that pin WHEN the restatement
  // must NOT appear.
  test.each<[string, V2, string, string]>([
    [
      "Tokyo event, Los Angeles device (the design's own example)",
      { ...TIMED, startTz: TOKYO },
      LA,
      "03:05 (19:05 Tokyo time)",
    ],
    [
      "the same, with a location after the restatement",
      { ...TIMED, startTz: TOKYO, location: "Ginza" },
      LA,
      "03:05 (19:05 Tokyo time) · Ginza",
    ],
    [
      "New York event, Los Angeles device: the city has a space",
      {
        ...TIMED,
        startsAt: "2026-10-13T14:05:00Z",
        startTz: "America/New_York",
      },
      LA,
      "07:05 (10:05 New York time)",
    ],
    [
      "New York event, Tokyo device (EAST of UTC; beside the table)",
      {
        ...TIMED,
        startsAt: "2026-10-13T14:05:00Z",
        startTz: "America/New_York",
      },
      TOKYO,
      "23:05 (10:05 New York time)",
    ],
    [
      "Los Angeles event, Tokyo device (EAST of UTC; beside the table)",
      { ...TIMED, startTz: LA },
      TOKYO,
      "19:05 (03:05 Los Angeles time)",
    ],
    [
      "Lagos event, London device, in December: London is UTC+0 and Lagos UTC+1 AT startsAt (CAL-125 R-1)",
      { ...TIMED, startsAt: "2026-12-10T10:05:00Z", startTz: "Africa/Lagos" },
      "Europe/London",
      "10:05 (11:05 Lagos time)",
    ],
  ])("%s", (_label, p, device, body) => {
    expect(reminderBody(p, device)).toBe(body);
  });

  test("a three-segment id is labelled by its LAST segment, underscores as spaces", () => {
    // Block 6 pins only the end of this body; the rest is the rows above.
    const p: V2 = { ...TIMED, startTz: "America/Argentina/Buenos_Aires" };
    const body = reminderBody(p, LA);
    expect(body, `the body was "${body}"`).toMatch(/ Buenos Aires time\)$/);
  });

  test.each<[string, V2, string, string]>([
    [
      "Lisbon event, London device: two ids, one clock - offsets are compared, never ids (v1 reading)",
      { ...TIMED, startsAt: "2026-12-10T10:05:00Z", startTz: "Europe/Lisbon" },
      "Europe/London",
      "10:05",
    ],
    [
      "Lagos event, London device, in July: both UTC+1 AT startsAt, so not foreign (CAL-125 R-1; v1 reading)",
      { ...TIMED, startsAt: "2026-07-10T10:05:00Z", startTz: "Africa/Lagos" },
      "Europe/London",
      "11:05",
    ],
    [
      "event and device in the same zone, with a location (v1 reading)",
      { ...TIMED, startTz: LA, location: "Ginza" },
      LA,
      "03:05 · Ginza",
    ],
    [
      "Tokyo event, Tokyo device: east of UTC, not foreign (v1 reading)",
      { ...TIMED, startTz: TOKYO },
      TOKYO,
      "19:05",
    ],
    [
      "a zone this device does not know is no zone (v1 reading)",
      { ...TIMED, startTz: "Mars/Olympus" },
      LA,
      "03:05",
    ],
    ["a v1 payload with no startTz (v1 reading)", { ...TIMED }, LA, "03:05"],
    [
      "an all-day payload is 'All day' whatever the zones (v1 reading)",
      { ...TIMED, allDay: true, startTz: TOKYO, startDate: "2026-10-13" },
      LA,
      "All day",
    ],
  ])("not foreign: %s", (_label, p, device, body) => {
    expect(reminderBody(p, device)).toBe(body);
  });

  test("not foreign: a device zone this runtime cannot format is no zone, and the body is the device's own time (CAL-125 R-2; v1 reading)", async () => {
    // With no second argument the device's zone is resolvedOptions().timeZone;
    // a runtime can report a name it cannot itself format. The stub is set
    // INSIDE inZone, so inZone's own resolvedOptions() read is untouched.
    const body = await inZone(LA, async () => {
      const original = Intl.DateTimeFormat.prototype.resolvedOptions;
      const spy = vi
        .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
        .mockImplementation(function (this: Intl.DateTimeFormat) {
          return { ...original.call(this), timeZone: "Etc/Unknown" };
        });
      try {
        return reminderBody({ ...TIMED, startTz: TOKYO });
      } finally {
        spy.mockRestore();
      }
    });
    expect(body).toBe("03:05");
  });
});

describe("reminderUrl opens an all-day payload on its startDate, on a device in any zone (CAL-125 AC-6, Block 6)", () => {
  // MECHANICAL: the URL, exactly. The v1 reading (startsAt's day in the
  // device's zone) opens /day/2026-12-09 in Los Angeles and Pago Pago - those
  // two rows discriminate. Tokyo and Kiritimati are east of UTC, where the v1
  // reading of THIS payload also gives 2026-12-10: they cannot tell the two
  // readings apart, and are here so that no zone is assumed.
  const ALL_DAY: V2 = {
    eventId: "evt-1",
    title: "Holiday",
    startsAt: "2026-12-10T00:00:00.000Z",
    allDay: true,
    location: null,
    startDate: "2026-12-10",
  };

  test.each([LA, TOKYO, "Pacific/Kiritimati", "Pacific/Pago_Pago"])(
    "on a device in %s it opens /day/2026-12-10?event=evt-1",
    (device) => {
      expect(reminderUrl(ALL_DAY, device)).toBe("/day/2026-12-10?event=evt-1");
    },
  );

  test("neither startsAt nor any zone is read for the day: a startsAt two days later still opens startDate, east of UTC too", () => {
    const p: V2 = { ...ALL_DAY, startsAt: "2026-12-12T00:00:00.000Z" };
    expect(reminderUrl(p, TOKYO)).toBe("/day/2026-12-10?event=evt-1");
    expect(reminderUrl(p, LA)).toBe("/day/2026-12-10?event=evt-1");
  });

  test("the eventId is still URL-encoded on the startDate path", () => {
    expect(reminderUrl({ ...ALL_DAY, eventId: "a b&c/d?e" }, LA)).toBe(
      "/day/2026-12-10?event=a%20b%26c%2Fd%3Fe",
    );
  });

  test.each<[string, V2, string]>([
    [
      "an all-day payload without a startDate (v1 reading)",
      { ...ALL_DAY, startDate: undefined },
      "/day/2026-12-09?event=evt-1",
    ],
    [
      "a TIMED payload that carries a startDate: the device's day of startsAt (v1 reading)",
      { ...ALL_DAY, allDay: false },
      "/day/2026-12-09?event=evt-1",
    ],
  ])("as v1 in Los Angeles: %s", (_label, p, url) => {
    const { startDate, ...rest } = p;
    const payload: V2 = startDate === undefined ? rest : p;
    expect(reminderUrl(payload, LA)).toBe(url);
  });
});

describe("showReminder uses the event's zone and date with the device's own zone (CAL-125 AC-5, AC-6)", () => {
  // The process zone IS the device zone here: showReminder passes no zone.
  // One device west of UTC and one east, each checked first.
  const TOKYO_PUSH = {
    eventId: "evt-1",
    title: "Flight",
    startsAt: "2026-10-13T10:05:00Z",
    allDay: false,
    location: null,
    startTz: TOKYO,
  };
  const ALL_DAY_PUSH = {
    eventId: "evt-2",
    title: "Holiday",
    startsAt: "2026-12-10T00:00:00.000Z",
    allDay: true,
    location: null,
    startTz: TOKYO,
    startDate: "2026-12-10",
  };

  test.each<[string, string, string]>([
    [LA, "03:05 (19:05 Tokyo time)", "/day/2026-10-13?event=evt-1"],
    [TOKYO, "19:05", "/day/2026-10-13?event=evt-1"],
  ])("a timed Tokyo push on a device in %s", async (device, body, url) => {
    const { target, showNotification } = fakeTarget();
    const seen = await inZone(device, async () => {
      await showReminder(target, { ...TOKYO_PUSH });
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    });
    expect(seen).toBe(device);
    expect(showNotification).toHaveBeenCalledWith("Flight", {
      body,
      data: { url },
      tag: "evt-1",
    });
  });

  test.each([LA, TOKYO])(
    "an all-day push for 10 December on a device in %s opens 10 December",
    async (device) => {
      const { target, showNotification } = fakeTarget();
      const seen = await inZone(device, async () => {
        await showReminder(target, { ...ALL_DAY_PUSH });
        return Intl.DateTimeFormat().resolvedOptions().timeZone;
      });
      expect(seen).toBe(device);
      expect(showNotification).toHaveBeenCalledWith("Holiday", {
        body: "All day",
        data: { url: "/day/2026-12-10?event=evt-2" },
        tag: "evt-2",
      });
    },
  );
});

// CAL-141 Contract Block 4 (AC-2, AC-3): a flight's reminder says its route.
// SETTLED (AC-2): every body below is a literal read out of Block 4's table,
// which reads it out of docs/wiki/design/kind-templates.md ("Reminder
// notification body: "{time} · {route}" -> "10:05 · SFO → JFK""; foreign zone
// "{your time} ({HH:mm} {City} time) · {route}") and voice.md. None is
// computed by calling routeOf: a test whose oracle is the function under it
// cannot fail. MECHANICAL (AC-3): a payload with NO `from` key is printed as
// CAL-125 printed it; the CAL-028 and CAL-125 tests above stand unedited.
// "absent" means the object has no `from` key; `from: ""` is a key that is
// present, and says "a flight with no From".
//
// Times measured with Node's Intl (2026-12-21): 2026-10-13T17:05:00Z is 10:05
// in Los Angeles (PDT); 2026-12-10T15:05:00Z is 07:05 in Los Angeles (PST) and
// 10:05 in New York (EST).
//
// ReminderPayload gains `from` in GREEN; the fixtures are typed as Flight so
// they type-check before and after, as CAL-125's V2 did.

type Flight = ReminderPayload & { startTz?: string; from?: string };

/** 10:05 on the Los Angeles device. */
const FLIGHT: Flight = {
  eventId: "evt-f",
  title: "Flight to New York",
  startsAt: "2026-10-13T17:05:00Z",
  allDay: false,
  location: "JFK",
};
const JFK_LONG = "John F. Kennedy International Airport, New York";

/** The parser's answer for data it must accept. */
function parsed(data: unknown): ReminderPayload {
  const p = parseReminderPayload(data);
  if (p === null) throw new Error("parseReminderPayload rejected the payload");
  return p;
}

describe("reminderBody says a flight's route after the time (CAL-141 AC-2, Block 4's table)", () => {
  test.each<[string, Flight, string]>([
    [
      "SFO to JFK, no startTz (AC-2)",
      { ...FLIGHT, from: "SFO", location: "JFK" },
      "10:05 · SFO → JFK",
    ],
    [
      "SFO to JFK, startTz the device's own zone (AC-2)",
      { ...FLIGHT, from: "SFO", location: "JFK", startTz: LA },
      "10:05 · SFO → JFK",
    ],
    [
      "both places shortened: San Francisco (SFO) to London Heathrow, UK",
      {
        ...FLIGHT,
        from: "San Francisco (SFO)",
        location: "London Heathrow, UK",
      },
      "10:05 · SFO → London Heathrow",
    ],
    [
      "a From and a null To",
      { ...FLIGHT, from: "SFO", location: null },
      "10:05 · From SFO",
    ],
    [
      'a From and an empty To ("")',
      { ...FLIGHT, from: "SFO", location: "" },
      "10:05 · From SFO",
    ],
    [
      'a flight with a To and no From (from "", owner decision 1)',
      { ...FLIGHT, from: "", location: "JFK" },
      "10:05 · To JFK",
    ],
    [
      'a From of "," (no short form) and a To',
      { ...FLIGHT, from: ",", location: "JFK" },
      "10:05 · To JFK",
    ],
    [
      "the design's foreign-zone example: New York event, Los Angeles device, in winter",
      {
        ...FLIGHT,
        startsAt: "2026-12-10T15:05:00Z",
        startTz: "America/New_York",
        from: "JFK",
        location: "SFO",
      },
      "07:05 (10:05 New York time) · JFK → SFO",
    ],
  ])("%s", (_label, p, body) => {
    expect(reminderBody(p, LA)).toBe(body);
  });

  test.each<[string, Flight]>([
    ['from "" and a null To', { ...FLIGHT, from: "", location: null }],
    ['from "" and an empty To', { ...FLIGHT, from: "", location: "" }],
    ['from "," and a null To', { ...FLIGHT, from: ",", location: null }],
    [
      'from "" and a To with text but no short form (", Terminal 2")',
      { ...FLIGHT, from: "", location: ", Terminal 2" },
    ],
  ])(
    "no route (neither place has a short form): the time alone, never the To raw - %s (PASSES ON ARRIVAL, unearned: see the handoff)",
    (_label, p) => {
      expect(reminderBody(p, LA)).toBe("10:05");
    },
  );

  test('an all-day flight is "All day", with no route (owner decision 3; PASSES ON ARRIVAL, unearned)', () => {
    const p: Flight = { ...FLIGHT, allDay: true, from: "SFO", location: "JFK" };
    expect(reminderBody(p, LA)).toBe("All day");
  });
});

describe("reminderBody without a from key is CAL-125's body: the location whole, no route (CAL-141 AC-3)", () => {
  test.each<[string, string | null, string]>([
    ["JFK: no To, no arrow", "JFK", "10:05 · JFK"],
    [
      "a long location is printed whole, not shortened",
      JFK_LONG,
      `10:05 · ${JFK_LONG}`,
    ],
    ["no location: the time alone", null, "10:05"],
  ])("%s", (_label, location, body) => {
    const p: Flight = { ...FLIGHT, location };
    expect("from" in p).toBe(false);
    expect(reminderBody(p, LA)).toBe(body);
  });

  test.each<[string, unknown]>([
    ["null", null],
    ["a number", 5],
    ["an object", {}],
    ["an array", ["SFO"]],
  ])(
    "a pushed from of %s is dropped, the payload is still shown, and the body is CAL-125's",
    (_label, from) => {
      const p = parsed({ ...FLIGHT, from });
      expect("from" in p).toBe(false);
      expect(reminderBody(p, LA)).toBe("10:05 · JFK");
    },
  );
});

describe("parseReminderPayload keeps any string from, the empty one included (CAL-141 Block 4)", () => {
  test('a pushed from of "" is kept as "": its presence says "a flight"', () => {
    const p = parsed({ ...FLIGHT, from: "" });
    expect("from" in p).toBe(true);
    expect(p).toStrictEqual({ ...FLIGHT, from: "" });
  });

  test("a pushed From is kept verbatim: not trimmed, not shortened", () => {
    expect(parsed({ ...FLIGHT, from: "  San Francisco (SFO) " })).toStrictEqual(
      { ...FLIGHT, from: "  San Francisco (SFO) " },
    );
  });
});

describe("showReminder shows a flight's route in the notification (CAL-141 AC-2)", () => {
  test.each<[string, unknown, string]>([
    [
      'from "SFO", location "JFK" (AC-2)',
      { ...FLIGHT, from: "SFO" },
      "10:05 · SFO → JFK",
    ],
    [
      'from "" (kept), location "JFK"',
      { ...FLIGHT, from: "" },
      "10:05 · To JFK",
    ],
    ["no from key, location JFK (AC-3)", { ...FLIGHT }, "10:05 · JFK"],
  ])("on a Los Angeles device: %s", async (_label, data, body) => {
    const { target, showNotification } = fakeTarget();
    const seen = await inZone(LA, async () => {
      await showReminder(target, data);
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    });
    expect(seen).toBe(LA);
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith("Flight to New York", {
      body,
      data: { url: "/day/2026-10-13?event=evt-f" },
      tag: "evt-f",
    });
  });
});
