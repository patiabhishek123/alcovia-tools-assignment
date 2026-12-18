import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ActionLogEntry,
  Coach,
  MetaData,
  Parent,
  ProgressLogRecord,
  PublicFaq,
  PublicProgressEntry,
  PublicSession,
  PublicStudent,
  RawFaq,
  RawProgressLog,
  RawSession,
  RawStudent,
  Roadmap,
  SessionRecord,
  StudentRecord,
} from "./types.js";

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const DEFAULT_DATA_DIR = path.join(DEFAULT_ROOT, "data");
const DEFAULT_ACTIONS_LOG_PATH = path.join(DEFAULT_ROOT, "actions_log.jsonl");

/** Formats a raw student name by trimming, collapsing spaces, and title-casing all-lowercase words. */
export function normalizeName(raw: string): string {
  const collapsed = raw.trim().replace(/\s+/g, " ");
  return collapsed
    .split(" ")
    .map((word) =>
      word === word.toLowerCase()
        ? word.replace(/(^|['’-])([a-z])/g, (_, prefix: string, ch: string) => {
            return prefix + ch.toUpperCase();
          })
        : word,
    )
    .join(" ");
}

/** Validates that year/month/day form a real Gregorian calendar date. */
function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/** Normalizes YYYY-MM-DD or DD/MM/YYYY into YYYY-MM-DD, throwing if invalid. */
export function normalizeDateToIso(raw: string): string {
  const trimmed = raw.trim();

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (!isValidCalendarDate(year, month, day)) {
      throw new Error(`Invalid ISO calendar date: ${raw}`);
    }
    return trimmed;
  }

  const dmyMatch = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(trimmed);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    if (!isValidCalendarDate(year, month, day)) {
      throw new Error(`Invalid DD/MM/YYYY calendar date: ${raw}`);
    }
    return `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
  }

  throw new Error(`Unrecognized date format: ${raw}`);
}

/** Parses an ISO-8601 datetime string (strict calendar date, T separator, timezone offset or Z) into epoch ms. */
export function parseInstantMs(raw: string): number {
  const trimmed = raw.trim();
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(
      trimmed,
    );
  if (!match) {
    throw new Error(
      `Invalid ISO-8601 datetime with timezone offset: ${raw}`,
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);

  if (!isValidCalendarDate(year, month, day)) {
    throw new Error(`Invalid calendar date in datetime: ${raw}`);
  }
  if (hour > 23 || minute > 59 || second > 59) {
    throw new Error(`Invalid time in datetime: ${raw}`);
  }
  if (match[7] !== "Z") {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour > 23 || offsetMinute > 59) {
      throw new Error(`Invalid timezone offset in datetime: ${raw}`);
    }
  }

  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid datetime: ${raw}`);
  }
  return ms;
}

/** Formats an epoch timestamp as YYYY-MM in the given IANA timezone. */
export function toYearMonthInTimezone(ms: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(ms));
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  if (!year || !month) {
    throw new Error(`Failed to format year-month for timezone: ${timezone}`);
  }
  return `${year}-${month}`;
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
}

function normalizeQuestionKey(question: string): string {
  return question.trim().toLowerCase().replace(/\s+/g, " ");
}

// --- Public projections (single place enforcing field stripping) ---

export function toPublicStudent(student: StudentRecord): PublicStudent {
  return {
    student_id: student.student_id,
    name: student.name,
    grade: student.grade,
    coach_id: student.coach_id,
    status: student.status,
  };
}

export function toPublicSession(session: SessionRecord): PublicSession {
  const rawSummary = session.summary_for_family;
  const summary =
    typeof rawSummary === "string" && rawSummary.trim().length > 0
      ? rawSummary
      : null;

  return {
    session_id: session.session_id,
    student_id: session.student_id,
    type: session.type,
    mentor_name: session.mentor_name,
    start: session.start,
    duration_min: session.duration_min,
    status: session.status,
    summary,
  };
}

export function toPublicProgressEntry(
  entry: ProgressLogRecord,
): PublicProgressEntry {
  return {
    log_id: entry.log_id,
    student_id: entry.student_id,
    date: entry.date,
    text: entry.text,
  };
}

export function toPublicFaq(faq: RawFaq): PublicFaq {
  return {
    faq_id: faq.faq_id,
    question: faq.question,
    answer: faq.answer,
    updated_at: faq.updated_at,
  };
}

export interface StoreOptions {
  dataDir?: string;
  actionsLogPath?: string;
}

/** In-memory normalized dataset with resettable state and JSONL action logging. */
export class DataStore {
  public readonly dataDir: string;
  public readonly actionsLogPath: string;

  public meta!: MetaData;
  public nowMs!: number;
  public students!: Map<string, StudentRecord>;
  public parents!: Map<string, Parent>;
  public coaches!: Map<string, Coach>;
  public roadmaps!: Map<string, Roadmap>;
  public sessions!: Map<string, SessionRecord>;
  public progressLogs!: ProgressLogRecord[];
  public faqs!: RawFaq[];
  public actionLogs!: ActionLogEntry[];

  private taskSeq = 0;
  private feedbackSeq = 0;

  constructor(options: StoreOptions = {}) {
    this.dataDir = options.dataDir ?? DEFAULT_DATA_DIR;
    this.actionsLogPath = options.actionsLogPath ?? DEFAULT_ACTIONS_LOG_PATH;
    this.loadFromDisk();
  }

  /** Reloads the original dataset from disk and resets in-memory mutations. */
  private loadFromDisk(): void {
    const meta = readJson<MetaData>(path.join(this.dataDir, "meta.json"));
    this.meta = meta;
    this.nowMs = parseInstantMs(meta.now);

    const rawStudents = readJson<RawStudent[]>(
      path.join(this.dataDir, "students.json"),
    );
    this.students = new Map();
    for (const raw of rawStudents) {
      const name = normalizeName(raw.name);
      this.students.set(raw.student_id, {
        ...raw,
        parent_ids: [...raw.parent_ids],
        name,
        normalized_name: name.toLowerCase(),
      });
    }

    const rawParents = readJson<Parent[]>(
      path.join(this.dataDir, "parents.json"),
    );
    this.parents = new Map(
      rawParents.map((p) => [p.parent_id, { ...p, student_ids: [...p.student_ids] }]),
    );

    const rawCoaches = readJson<Coach[]>(
      path.join(this.dataDir, "coaches.json"),
    );
    this.coaches = new Map(
      rawCoaches.map((c) => [c.coach_id, { ...c, student_ids: [...c.student_ids] }]),
    );

    const rawRoadmaps = readJson<Roadmap[]>(
      path.join(this.dataDir, "roadmaps.json"),
    );
    this.roadmaps = new Map(
      rawRoadmaps.map((r) => [r.student_id, structuredClone(r)]),
    );

    const rawSessions = readJson<RawSession[]>(
      path.join(this.dataDir, "sessions.json"),
    );
    this.sessions = new Map();
    for (const raw of rawSessions) {
      // Deduplicate by session_id (e.g., duplicate S057 in sessions.json).
      if (this.sessions.has(raw.session_id)) continue;
      this.sessions.set(raw.session_id, {
        ...raw,
        start_ms: parseInstantMs(raw.start),
      });
    }

    const rawLogs = readJson<RawProgressLog[]>(
      path.join(this.dataDir, "progress_logs.json"),
    );
    this.progressLogs = rawLogs.map((raw) => ({
      ...raw,
      // Normalize casing (e.g., L010 has "st003") and DD/MM/YYYY dates.
      student_id: raw.student_id.trim().toUpperCase(),
      date: normalizeDateToIso(raw.date),
    }));

    const rawFaqs = readJson<RawFaq[]>(path.join(this.dataDir, "faqs.json"));
    const latestByQuestion = new Map<string, RawFaq>();
    for (const faq of rawFaqs) {
      const key = normalizeQuestionKey(faq.question);
      const existing = latestByQuestion.get(key);
      // Keep only the most recently updated entry when questions conflict.
      if (!existing || faq.updated_at > existing.updated_at) {
        latestByQuestion.set(key, faq);
      }
    }
    this.faqs = [...latestByQuestion.values()];

    this.actionLogs = [];
    this.taskSeq = 0;
    this.feedbackSeq = 0;
  }

  /** Restores the original dataset and clears actions_log.jsonl. */
  public reset(): void {
    this.loadFromDisk();
    fs.writeFileSync(this.actionsLogPath, "", "utf8");
  }

  /** Appends an action entry to memory and to actions_log.jsonl. */
  public appendAction(entry: ActionLogEntry): void {
    this.actionLogs.push(entry);
    fs.appendFileSync(this.actionsLogPath, `${JSON.stringify(entry)}\n`, "utf8");
  }

  /** Generates the next sequential escalation task ID (e.g., T-0001). */
  public nextTaskId(): string {
    this.taskSeq += 1;
    return `T-${String(this.taskSeq).padStart(4, "0")}`;
  }

  /** Generates the next sequential feedback ID (e.g., FB-0001). */
  public nextFeedbackId(): string {
    this.feedbackSeq += 1;
    return `FB-${String(this.feedbackSeq).padStart(4, "0")}`;
  }

  /** Counts reschedules recorded for a student in the given YYYY-MM (in meta.timezone). */
  public countReschedulesInMonth(studentId: string, yearMonth: string): number {
    let count = 0;
    for (const entry of this.actionLogs) {
      if (
        entry.action === "reschedule_session" &&
        entry.student_id === studentId &&
        toYearMonthInTimezone(parseInstantMs(entry.timestamp), this.meta.timezone) ===
          yearMonth
      ) {
        count += 1;
      }
    }
    return count;
  }
}
