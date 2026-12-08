import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  currentFixedTimeSlot,
  isMissedFixedTimeRun,
  isSameSchedule,
  nextScheduledRunAt,
} from "./Schedule.ts";

const inNewYork = (iso: string) => DateTime.makeZonedUnsafe(iso, { timeZone: "America/New_York" });
const nextCron = (expression: string, from: string) => {
  const next = nextScheduledRunAt({ type: "cron", expression }, inNewYork(from));
  return next ? DateTime.formatIso(next) : null;
};

describe("scheduled task schedule calculation", () => {
  it("skips to the next matching fixed-time weekday", () => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      DateTime.makeZonedUnsafe(
        {
          year: 2026,
          month: 7,
          day: 3,
          hour: 10,
          minute: 0,
          second: 0,
          millisecond: 0,
        },
        { timeZone: "America/Los_Angeles", adjustForTimeZone: true },
      ),
    );
    const parts = next ? DateTime.toParts(next) : null;
    expect(parts?.weekDay).toBe(1);
    expect(parts?.hour).toBe(9);
    expect(parts?.minute).toBe(0);
  });

  it.each([
    { from: "2026-11-01T05:00:00.000Z", expected: "2026-11-01T05:30:00.000Z" },
    { from: "2026-11-01T05:31:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
    { from: "2026-11-01T06:00:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
  ])("schedules a repeated fall-back time once from $from", ({ from, expected }) => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "01:30", weekdays: [0] },
      DateTime.makeZonedUnsafe(from, { timeZone: "America/New_York" }),
    );
    expect(next ? DateTime.formatIso(next) : null).toBe(expected);
  });

  it.each([
    // 09:00 on weekdays in New York, from a Saturday.
    {
      expression: "0 9 * * 1-5",
      from: "2026-12-05T12:00:00.000Z",
      expected: "2026-12-07T14:00:00.000Z",
    },
    {
      expression: "*/15 * * * *",
      from: "2026-12-08T04:07:00.000Z",
      expected: "2026-12-08T04:15:00.000Z",
    },
    // 01:30 repeats when clocks go back; it runs once, at the first.
    {
      expression: "30 1 * * *",
      from: "2026-11-01T05:31:00.000Z",
      expected: "2026-11-02T06:30:00.000Z",
    },
    // An every-hour cron keeps running through the repeated hour: 01:45 EDT, then 01:00 EST.
    {
      expression: "*/15 * * * *",
      from: "2026-11-01T05:45:00.000Z",
      expected: "2026-11-01T06:00:00.000Z",
    },
    {
      expression: "*/15 0-23 * * *",
      from: "2026-11-01T05:45:00.000Z",
      expected: "2026-11-01T06:00:00.000Z",
    },
    // 02:30 does not exist when clocks go forward; it runs once, an hour later at 03:30.
    {
      expression: "30 2 * * *",
      from: "2026-03-08T05:00:00.000Z",
      expected: "2026-03-08T07:30:00.000Z",
    },
    { expression: "0 0 31 2 *", from: "2026-12-08T00:00:00.000Z", expected: null },
  ])("runs cron $expression on the server's clock from $from", ({ expression, from, expected }) => {
    expect(nextCron(expression, from)).toBe(expected);
  });

  it("skips a cron slot the server was down for, as a fixed time does", () => {
    const schedule = { type: "cron", expression: "0 * * * *" } as const;
    const dueAt = inNewYork("2026-12-08T03:00:00.000Z");
    expect(isMissedFixedTimeRun(schedule, dueAt, inNewYork("2026-12-08T03:05:00.000Z"))).toBe(
      false,
    );
    expect(isMissedFixedTimeRun(schedule, dueAt, inNewYork("2026-12-08T03:30:00.000Z"))).toBe(true);
    const slot = currentFixedTimeSlot(schedule, inNewYork("2026-12-08T04:05:00.000Z"));
    expect(slot ? DateTime.formatIso(slot) : null).toBe("2026-12-08T04:00:00.000Z");
    // With several slots in the grace window, the one due is the latest, on the server's clock.
    const frequent = currentFixedTimeSlot(
      { type: "cron", expression: "*/5 23 * * *" },
      inNewYork("2026-12-08T04:08:00.000Z"),
    );
    expect(frequent ? DateTime.formatIso(frequent) : null).toBe("2026-12-08T04:05:00.000Z");
  });

  it("compares schedules structurally", () => {
    expect(
      isSameSchedule(
        { type: "cron", expression: "0 9  * * 1-5" },
        { type: "cron", expression: "0 9 * * 1-5" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "cron", expression: "0 9 * * *" },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
        { type: "once", runAt: "2026-11-01T08:00:00.000Z" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 60_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 30_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 120_000 }),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [5, 1] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 5, 5] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [] },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 3] },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:30" },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "interval", everyMs: 60_000 },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(false);
  });
});
