import { MIN_SCHEDULED_TASK_INTERVAL_MS, type ScheduledTaskSchedule } from "@t3tools/contracts";
import * as Cron from "effect/Cron";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

const MINUTE_MS = 60_000;

export function parseTimeOfDay(value: string): { hour: number; minute: number } | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function effectiveIntervalMs(everyMs: number): number {
  return Math.max(everyMs, MIN_SCHEDULED_TASK_INTERVAL_MS);
}

export function nextScheduledRunAt(
  schedule: ScheduledTaskSchedule,
  from: DateTime.DateTime,
): DateTime.DateTime | null {
  if (schedule.type === "webhook") return null;
  if (schedule.type === "once") {
    const runAt = DateTime.make(schedule.runAt);
    return Option.isSome(runAt) &&
      DateTime.toEpochMillis(runAt.value) > DateTime.toEpochMillis(from)
      ? runAt.value
      : null;
  }
  if (schedule.type === "interval") {
    // Intervals advance elapsed time, including across daylight-saving changes.
    return DateTime.addDuration(from, effectiveIntervalMs(schedule.everyMs));
  }
  if (schedule.type === "cron") {
    // Callers pass the server's zone, as for fixed-time schedules. An every-hour cron keeps
    // running through the hour repeated when clocks go back; a set hour runs once.
    try {
      const parsed = Cron.parseUnsafe(schedule.expression);
      const everyHour = parsed.hours.size === 0 || parsed.hours.size === 24;
      const cron = everyHour
        ? Cron.parseUnsafe(schedule.expression, undefined, { onDstOverlap: "both" })
        : parsed;
      const next = Cron.next(cron, from);
      return DateTime.isZoned(from)
        ? DateTime.makeZonedUnsafe(next, { timeZone: from.zone })
        : DateTime.makeUnsafe(next);
    } catch {
      // An expression that never matches, such as February 31.
      return null;
    }
  }

  const time = parseTimeOfDay(schedule.timeOfDay);
  if (time === null) return null;
  const weekdays =
    schedule.weekdays && schedule.weekdays.length > 0 ? new Set(schedule.weekdays) : null;
  for (let offset = 0; offset <= 7; offset += 1) {
    // Resolve the wall time afresh: keeping the offset of `from` would pick the
    // repeated fall-back hour once `from` is in it, scheduling the slot twice.
    const candidate = DateTime.mutate(DateTime.add(from, { days: offset }), (date) =>
      date.setUTCHours(time.hour, time.minute, 0, 0),
    );
    if (DateTime.toEpochMillis(candidate) <= DateTime.toEpochMillis(from)) continue;
    if (weekdays !== null && !weekdays.has(DateTime.toParts(candidate).weekDay)) continue;
    return candidate;
  }
  return null;
}

export function cronKey(expression: string): string {
  return expression.trim().split(/\s+/).join(" ");
}

function weekdayKey(weekdays: ReadonlyArray<number> | undefined): string {
  const unique = [...new Set(weekdays ?? [])].toSorted((x, y) => x - y);
  if (unique.length === 0 || unique.length === 7) return "daily";
  return unique.join(",");
}

export function isSameSchedule(a: ScheduledTaskSchedule, b: ScheduledTaskSchedule): boolean {
  if (a.type === "interval") {
    return (
      b.type === "interval" && effectiveIntervalMs(a.everyMs) === effectiveIntervalMs(b.everyMs)
    );
  }
  if (a.type === "webhook") return b.type === "webhook";
  if (a.type === "once") return b.type === "once" && Date.parse(a.runAt) === Date.parse(b.runAt);
  if (a.type === "cron") {
    return b.type === "cron" && cronKey(a.expression) === cronKey(b.expression);
  }
  if (b.type !== "fixed_time") return false;
  // Compare parsed times so padded-hour edits do not reschedule pending runs.
  const aTime = parseTimeOfDay(a.timeOfDay);
  const bTime = parseTimeOfDay(b.timeOfDay);
  return (
    aTime !== null &&
    bTime !== null &&
    aTime.hour === bTime.hour &&
    aTime.minute === bTime.minute &&
    weekdayKey(a.weekdays) === weekdayKey(b.weekdays)
  );
}

const MISSED_FIXED_TIME_GRACE_MS = 10 * MINUTE_MS;

/** Wall-clock schedules skip a slot the server was down for, rather than run it late. */
function isWallClockSchedule(schedule: ScheduledTaskSchedule): boolean {
  return schedule.type === "fixed_time" || schedule.type === "cron";
}

export function isMissedFixedTimeRun(
  schedule: ScheduledTaskSchedule,
  dueAt: DateTime.DateTime,
  now: DateTime.DateTime,
): boolean {
  if (!isWallClockSchedule(schedule)) return false;
  return DateTime.toEpochMillis(now) - DateTime.toEpochMillis(dueAt) > MISSED_FIXED_TIME_GRACE_MS;
}

/**
 * The latest wall-clock slot that `now` is no more than the grace period past, if any. A
 * server back after missing one slot can still be on time for a later one.
 */
export function currentFixedTimeSlot(
  schedule: ScheduledTaskSchedule,
  now: DateTime.DateTime,
): DateTime.DateTime | null {
  if (!isWallClockSchedule(schedule)) return null;
  // A cron can have several slots in the window; the last one is the one that was due.
  let current: DateTime.DateTime | null = null;
  let from = DateTime.subtract(now, { milliseconds: MISSED_FIXED_TIME_GRACE_MS + 1 });
  for (;;) {
    const slot = nextScheduledRunAt(schedule, from);
    if (slot === null || DateTime.toEpochMillis(slot) > DateTime.toEpochMillis(now)) return current;
    current = slot;
    from = slot;
  }
}
