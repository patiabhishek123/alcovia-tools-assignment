import { parseInstantMs, toYearMonthInTimezone, type DataStore } from "./store.js";
import { ToolError, type SessionRecord, type StudentRecord } from "./types.js";

// Policy values per latest FAQs:
// - F017 (2026-09-01, supersedes F002): 12h notice, max 3 reschedules/month.
// - F016 (2026-11-15): winter break from 30 December to 3 January (no sessions).
export const MIN_RESCHEDULE_NOTICE_HOURS = 12;
export const MAX_RESCHEDULES_PER_MONTH = 3;
export const WINTER_BREAK_START_DATE = "2026-12-30";
export const WINTER_BREAK_END_DATE = "2027-01-03";

/** Formats an epoch timestamp as YYYY-MM-DD in the given IANA timezone. */
export function toDateInTimezone(ms: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  if (!year || !month || !day) {
    throw new Error(`Failed to format date for timezone: ${timezone}`);
  }
  return `${year}-${month}-${day}`;
}

/** Returns true if any part of a session falls within the winter break (inclusive, in timezone). */
export function isInWinterBreak(
  startMs: number,
  durationMin: number,
  timezone: string,
): boolean {
  const endMs = startMs + durationMin * 60_000 - 1;
  const startDate = toDateInTimezone(startMs, timezone);
  const endDate = toDateInTimezone(endMs, timezone);
  return (
    (startDate >= WINTER_BREAK_START_DATE && startDate <= WINTER_BREAK_END_DATE) ||
    (endDate >= WINTER_BREAK_START_DATE && endDate <= WINTER_BREAK_END_DATE)
  );
}

/** Validates all business rules before rescheduling a session. */
export function validateReschedule(
  store: DataStore,
  student: StudentRecord,
  session: SessionRecord,
  rawNewDatetime: string,
): { newStart: string; newStartMs: number } {
  if (student.status === "paused") {
    throw new ToolError(
      "invalid_request",
      `Cannot reschedule sessions while student '${student.student_id}' is paused. Contact the coach to resume or escalate.`,
    );
  }

  if (session.status === "completed") {
    throw new ToolError(
      "invalid_request",
      `Session '${session.session_id}' is already completed and cannot be rescheduled.`,
    );
  }

  if (session.status === "cancelled") {
    throw new ToolError(
      "invalid_request",
      `Session '${session.session_id}' is cancelled and cannot be rescheduled.`,
    );
  }

  if (session.start_ms <= store.nowMs) {
    throw new ToolError(
      "invalid_request",
      `Session '${session.session_id}' is in the past and cannot be rescheduled.`,
    );
  }

  const noticeMs = MIN_RESCHEDULE_NOTICE_HOURS * 60 * 60 * 1000;
  if (session.start_ms - store.nowMs < noticeMs) {
    throw new ToolError(
      "invalid_request",
      `Sessions require at least ${MIN_RESCHEDULE_NOTICE_HOURS} hours' notice to reschedule.`,
    );
  }

  const newStart = rawNewDatetime.trim();
  let newStartMs: number;
  try {
    newStartMs = parseInstantMs(newStart);
  } catch {
    throw new ToolError(
      "invalid_request",
      "new_datetime must be a valid ISO-8601 datetime with timezone offset (e.g., 2026-12-28T17:30:00+05:30).",
    );
  }

  if (newStartMs <= store.nowMs) {
    throw new ToolError(
      "invalid_request",
      "new_datetime must be in the future.",
    );
  }

  if (newStartMs === session.start_ms) {
    throw new ToolError(
      "invalid_request",
      "new_datetime is the same as the session's current start time.",
    );
  }

  if (isInWinterBreak(newStartMs, session.duration_min, store.meta.timezone)) {
    throw new ToolError(
      "invalid_request",
      `Sessions cannot be scheduled during the winter break (${WINTER_BREAK_START_DATE} to ${WINTER_BREAK_END_DATE}).`,
    );
  }

  const currentMonth = toYearMonthInTimezone(store.nowMs, store.meta.timezone);
  const usedReschedules = store.countReschedulesInMonth(
    student.student_id,
    currentMonth,
  );
  if (usedReschedules >= MAX_RESCHEDULES_PER_MONTH) {
    throw new ToolError(
      "invalid_request",
      `Monthly reschedule limit (${MAX_RESCHEDULES_PER_MONTH} per month) has already been reached for student '${student.student_id}'.`,
    );
  }

  const newEndMs = newStartMs + session.duration_min * 60_000;
  for (const other of store.sessions.values()) {
    if (other.session_id === session.session_id) continue;
    if (other.status === "cancelled") continue;

    const otherStartMs = other.start_ms;
    const otherEndMs = otherStartMs + other.duration_min * 60_000;
    const overlaps = newStartMs < otherEndMs && otherStartMs < newEndMs;
    if (!overlaps) continue;

    if (other.student_id === session.student_id) {
      throw new ToolError(
        "invalid_request",
        "The requested time conflicts with another session for this student.",
      );
    }

    if (other.mentor_id === session.mentor_id) {
      throw new ToolError(
        "invalid_request",
        "The mentor is not available at the requested time.",
      );
    }
  }

  return { newStart, newStartMs };
}
