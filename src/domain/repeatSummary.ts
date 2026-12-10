import type { Recurrence } from "../../shared/recurrence";

/** The part of a rule that says when it repeats. */
export type RepeatPattern = Pick<
  Recurrence,
  "freq" | "interval" | "byWeekday" | "monthly"
>;
/** A pattern and how the series ends. */
export type RepeatRule = RepeatPattern & Pick<Recurrence, "until" | "count">;

// English only (CAL-131, PO decision 2): the device's locale is never read.
const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const ORDINALS = ["first", "second", "third", "fourth", "fifth"];

type CalendarDate = {
  year: number;
  month: number;
  day: number;
  weekday: number;
};

/** A `yyyy-MM-dd` string that names a real day, or null. No zone is read. */
function readDate(s: string): CalendarDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  // UTC arithmetic on the parsed parts only, to validate and find the weekday.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day, weekday: date.getUTCDay() };
}

function readStart(startDate: string): CalendarDate {
  const start = readDate(startDate);
  if (!start) throw new RangeError(`Not a calendar date: ${startDate}`);
  return start;
}

/** "a", "a and b", "a, b and c". */
function joinDays(names: string[]): string {
  const last = names.slice(-1).join("");
  const rest = names.slice(0, -1);
  return rest.length === 0 ? last : `${rest.join(", ")} and ${last}`;
}

/** Monday first, Sunday last. */
const mondayFirst = (a: number, b: number) => ((a + 6) % 7) - ((b + 6) % 7);

function weeklyPattern(
  rule: RepeatPattern,
  start: CalendarDate,
  n: number,
): string {
  const days = [...new Set([...(rule.byWeekday ?? []), start.weekday])];
  days.sort(mondayFirst);
  const weekdays = days.length === 5 && days.every((w) => w >= 1 && w <= 5);
  const everyDay = days.length === 7;
  const names = days.map((w) => `${DAYS[w]}`);
  if (n === 1) {
    if (weekdays) return "Every weekday";
    if (everyDay) return "Every day";
    if (days.length === 1) return `Every ${names[0]}`;
    return `Every week on ${joinDays(names)}`;
  }
  const on = weekdays ? "weekdays" : everyDay ? "every day" : joinDays(names);
  return `Every ${n} weeks on ${on}`;
}

function monthlyPart(rule: RepeatPattern, start: CalendarDate): string {
  const day = DAYS[start.weekday];
  if (rule.monthly === "nth") {
    return `the ${ORDINALS[Math.ceil(start.day / 7) - 1]} ${day}`;
  }
  if (rule.monthly === "last") return `the last ${day}`;
  return `day ${start.day}`;
}

/** The grammar's `pattern`: no end. "Every 2 weeks on Monday and Thursday" */
export function repeatPattern(rule: RepeatPattern, startDate: string): string {
  const start = readStart(startDate);
  const n = rule.interval ?? 1;
  switch (rule.freq) {
    case "daily":
      return n === 1 ? "Every day" : `Every ${n} days`;
    case "weekly":
      return weeklyPattern(rule, start, n);
    case "monthly":
      return `Every ${n === 1 ? "month" : `${n} months`} on ${monthlyPart(rule, start)}`;
    case "yearly":
      return `Every ${n === 1 ? "year" : `${n} years`} on ${start.day} ${MONTHS[start.month - 1]}`;
  }
}

/** The grammar's `summary`: pattern, then the end if there is one. */
export function repeatSummary(rule: RepeatRule, startDate: string): string {
  let sentence = repeatPattern(rule, startDate);
  // An until that is not a real date is left out, never thrown (PO decision 7).
  const until = rule.until === null ? null : readDate(rule.until);
  if (until) {
    const month = MONTHS[until.month - 1]?.slice(0, 3);
    sentence += `, until ${until.day} ${month} ${String(until.year).padStart(4, "0")}`;
  }
  if (rule.count !== undefined) {
    sentence += rule.count === 1 ? ", 1 time" : `, ${rule.count} times`;
  }
  return sentence;
}
