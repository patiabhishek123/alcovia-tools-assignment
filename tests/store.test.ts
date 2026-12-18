import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DataStore,
  normalizeDateToIso,
  normalizeName,
  parseInstantMs,
  toPublicFaq,
  toPublicProgressEntry,
  toPublicSession,
  toPublicStudent,
} from "../src/store.js";

describe("DataStore normalization", () => {
  let tmpDir: string;
  let logPath: string;
  let store: DataStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcovia-store-"));
    logPath = path.join(tmpDir, "actions_log.jsonl");
    store = new DataStore({ actionsLogPath: logPath });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("loads meta.now as the authoritative timestamp", () => {
    expect(store.meta.now).toBe("2026-12-21T10:00:00+05:30");
    expect(store.nowMs).toBe(Date.parse("2026-12-21T04:30:00Z"));
  });

  it("normalizes student names while preserving mixed-case names", () => {
    expect(normalizeName(" aarav khanna")).toBe("Aarav Khanna");
    expect(normalizeName("Kiara D'Souza")).toBe("Kiara D'Souza");
    expect(store.students.get("ST011")?.name).toBe("Aarav Khanna");
    expect(store.students.get("ST011")?.normalized_name).toBe("aarav khanna");
    expect(store.students.get("ST014")?.name).toBe("Kiara D'Souza");
  });

  it("deduplicates sessions by session_id (S057 appears once)", () => {
    expect(store.sessions.size).toBe(68);
    expect(store.sessions.has("S057")).toBe(true);
  });

  it("parses UTC session timestamps correctly against IST now", () => {
    const s007 = store.sessions.get("S007")!;
    const s008 = store.sessions.get("S008")!;
    // S007 is 2026-12-21T06:00:00Z = 11:30+05:30 (1.5h after now)
    expect(s007.start_ms - store.nowMs).toBe(90 * 60 * 1000);
    // S008 is 2026-12-20T12:30:00Z = 18:00+05:30 (16h before now)
    expect(s008.start_ms).toBeLessThan(store.nowMs);
  });

  it("normalizes DD/MM/YYYY dates and lowercase student_id in progress logs", () => {
    const byId = new Map(store.progressLogs.map((l) => [l.log_id, l]));
    expect(byId.get("L006")?.date).toBe("2026-12-17");
    expect(byId.get("L023")?.date).toBe("2026-12-07");
    expect(byId.get("L042")?.date).toBe("2026-11-09");
    expect(byId.get("L010")?.student_id).toBe("ST003");
    expect(store.progressLogs).toHaveLength(57);
  });

  it("keeps only the latest FAQ entry when duplicate questions exist", () => {
    const faqIds = new Set(store.faqs.map((f) => f.faq_id));
    expect(faqIds.has("F017")).toBe(true);
    expect(faqIds.has("F002")).toBe(false);
    expect(faqIds.has("F018")).toBe(true);
    expect(faqIds.has("F003")).toBe(false);
    expect(store.faqs).toHaveLength(22);
  });

  it("strips private/internal fields in public projections", () => {
    const student = toPublicStudent(store.students.get("ST001")!);
    expect(Object.keys(student)).toEqual([
      "student_id",
      "name",
      "grade",
      "coach_id",
      "status",
    ]);

    const s010 = toPublicSession(store.sessions.get("S010")!);
    expect("internal_note" in s010).toBe(false);
    expect("mentor_id" in s010).toBe(false);

    const s011 = toPublicSession(store.sessions.get("S011")!);
    expect(s011.summary).toBeNull();

    const s001 = toPublicSession(store.sessions.get("S001")!);
    expect(s001.summary).toBeNull();

    const entry = toPublicProgressEntry(store.progressLogs[0]!);
    expect("logged_by" in entry).toBe(false);

    const faq = toPublicFaq(store.faqs[0]!);
    expect("category" in faq).toBe(false);
    expect("audience" in faq).toBe(false);
  });

  it("validates dates and datetimes strictly", () => {
    expect(() => normalizeDateToIso("31/02/2026")).toThrow();
    expect(() => normalizeDateToIso("2026-13-01")).toThrow();
    expect(() => normalizeDateToIso("12-17-2026")).toThrow();
    expect(() => parseInstantMs("2026-12-25T10:00:00")).toThrow();
    expect(() => parseInstantMs("2026-02-30T10:00:00+05:30")).toThrow();
    expect(() => parseInstantMs("2026-12-28 17:30:00+05:30")).toThrow();
    expect(() => parseInstantMs("2026-12-28T25:00:00+05:30")).toThrow();
    expect(() => parseInstantMs("2026-12-28T17:30:00+24:00")).toThrow();
    expect(() => parseInstantMs("not-a-dateZ")).toThrow();
    expect(parseInstantMs("2026-12-28T17:30+05:30")).toBe(
      Date.parse("2026-12-28T12:00:00Z"),
    );
  });

  it("appends actions to JSONL and clears state + log on reset()", () => {
    const taskId = store.nextTaskId();
    const feedbackId = store.nextFeedbackId();
    expect(taskId).toBe("T-0001");
    expect(feedbackId).toBe("FB-0001");

    store.appendAction({
      action: "reschedule_session",
      timestamp: store.meta.now,
      caller_id: "P014",
      role: "parent",
      session_id: "S005",
      student_id: "ST014",
      old_datetime: store.sessions.get("S005")!.start,
      new_datetime: "2026-12-28T17:30:00+05:30",
    });
    store.sessions.get("S005")!.start = "2026-12-28T17:30:00+05:30";

    expect(store.countReschedulesInMonth("ST014", "2026-12")).toBe(1);
    const lines = fs.readFileSync(logPath, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).session_id).toBe("S005");

    store.reset();
    expect(store.sessions.get("S005")!.start).toBe("2026-12-29T16:30:00+05:30");
    expect(store.actionLogs).toHaveLength(0);
    expect(store.nextTaskId()).toBe("T-0001");
    expect(store.nextFeedbackId()).toBe("FB-0001");
    expect(fs.readFileSync(logPath, "utf8")).toBe("");
  });
});
