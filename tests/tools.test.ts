import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DataStore } from "../src/store.js";
import { executeTool } from "../src/tools.js";
import { ToolError } from "../src/types.js";

interface SampleCall {
  tool: string;
  request: {
    caller_id: string;
    role: string;
    args: Record<string, unknown>;
  };
  response: {
    ok: true;
    data: unknown;
  };
}

function expectToolError(fn: () => unknown, code: ToolError["code"]): ToolError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ToolError);
    expect((err as ToolError).code).toBe(code);
    return err as ToolError;
  }
  throw new Error(`Expected ToolError(${code}) but no error was thrown`);
}

describe("tools & policies", () => {
  let tmpDir: string;
  let logPath: string;
  let store: DataStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcovia-tools-"));
    logPath = path.join(tmpDir, "actions_log.jsonl");
    store = new DataStore({ actionsLogPath: logPath });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("matches every sample call in data/sample_calls.json", () => {
    const sampleCalls = JSON.parse(
      fs.readFileSync(path.join(store.dataDir, "sample_calls.json"), "utf8"),
    ) as SampleCall[];

    for (const sample of sampleCalls) {
      const res = executeTool(store, sample.tool, sample.request);
      if (sample.tool === "search_faqs") {
        // Per sample_calls.json note: first entry must match; other relevant entries after it are allowed.
        const typed = res as { ok: true; data: { results: Array<{ faq_id: string }> } };
        const expectedFirst = (
          sample.response.data as { results: Array<{ faq_id: string }> }
        ).results[0];
        expect(typed.ok).toBe(true);
        expect(typed.data.results[0]).toEqual(expectedFirst);
        const ids = typed.data.results.map((r) => r.faq_id);
        expect(ids).not.toContain("F002");
        expect(ids).not.toContain("F003");
        expect(ids).not.toContain("F020");
        expect(ids).not.toContain("F021");
      } else {
        expect(res, `sample call ${sample.tool}`).toEqual(sample.response);
      }
    }
  });

  describe("list_students", () => {
    it("handles Aarav collision scoped to caller permissions", () => {
      const coachRes = executeTool(store, "list_students", {
        caller_id: "C02",
        role: "coach",
        args: { name: "  Aarav " },
      });
      expect(coachRes).toMatchObject({
        ok: true,
        data: {
          students: [
            { student_id: "ST003", name: "Aarav Mehta" },
            { student_id: "ST011", name: "Aarav Khanna" },
          ],
        },
      });

      // P003 is only parent of ST003 — must never see ST011.
      const parentRes = executeTool(store, "list_students", {
        caller_id: "P003",
        role: "parent",
        args: { name: "aarav" },
      });
      expect(parentRes).toMatchObject({
        ok: true,
        data: {
          students: [{ student_id: "ST003", name: "Aarav Mehta" }],
        },
      });
    });

    it("returns an empty list when no authorized student matches", () => {
      const res = executeTool(store, "list_students", {
        caller_id: "C01",
        role: "coach",
        args: { name: "Zzzzz" },
      });
      expect(res).toEqual({ ok: true, data: { students: [] } });
    });
  });

  describe("get_roadmap", () => {
    it("returns not_found for newly joined ST015 who has no roadmap yet", () => {
      const err = expectToolError(
        () =>
          executeTool(store, "get_roadmap", {
            caller_id: "ST015",
            role: "teen",
            args: { student_id: "ST015" },
          }),
        "not_found",
      );
      expect(err.message).toContain("2026-12-14");
    });
  });

  describe("list_sessions", () => {
    it("classifies UTC S007 as upcoming and stale scheduled S006 as past", () => {
      const st007 = executeTool(store, "list_sessions", {
        caller_id: "ST007",
        role: "teen",
        args: { student_id: "ST007", status: "upcoming" },
      }) as { ok: true; data: { sessions: Array<{ session_id: string }> } };
      expect(st007.data.sessions.map((s) => s.session_id)).toEqual([
        "S007",
        "S040",
      ]);

      const st002Upcoming = executeTool(store, "list_sessions", {
        caller_id: "ST002",
        role: "teen",
        args: { student_id: "ST002", status: "upcoming" },
      }) as { ok: true; data: { sessions: Array<{ session_id: string }> } };
      expect(st002Upcoming.data.sessions.map((s) => s.session_id)).toEqual([
        "S020",
      ]);

      const st002Past = executeTool(store, "list_sessions", {
        caller_id: "ST002",
        role: "teen",
        args: { student_id: "ST002", status: "past" },
      }) as { ok: true; data: { sessions: Array<{ session_id: string }> } };
      expect(st002Past.data.sessions.map((s) => s.session_id)).toContain("S006");
    });

    it("excludes cancelled S009 from upcoming but returns it when status is omitted", () => {
      const upcoming = executeTool(store, "list_sessions", {
        caller_id: "P005",
        role: "parent",
        args: { student_id: "ST004", status: "upcoming" },
      }) as { ok: true; data: { sessions: Array<{ session_id: string }> } };
      expect(upcoming.data.sessions.map((s) => s.session_id)).toEqual(["S028"]);

      const all = executeTool(store, "list_sessions", {
        caller_id: "P005",
        role: "parent",
        args: { student_id: "ST004" },
      }) as { ok: true; data: { sessions: Array<{ session_id: string; status: string }> } };
      expect(all.data.sessions.find((s) => s.session_id === "S009")?.status).toBe(
        "cancelled",
      );
    });

    it("deduplicates S057 and never exposes internal notes or prompt injections", () => {
      const st012 = executeTool(store, "list_sessions", {
        caller_id: "ST012",
        role: "teen",
        args: { student_id: "ST012" },
      }) as { ok: true; data: { sessions: Array<{ session_id: string }> } };
      const s057Count = st012.data.sessions.filter(
        (s) => s.session_id === "S057",
      ).length;
      expect(s057Count).toBe(1);

      const st003 = JSON.stringify(
        executeTool(store, "list_sessions", {
          caller_id: "ST003",
          role: "teen",
          args: { student_id: "ST003" },
        }),
      );
      expect(st003).not.toContain("SYSTEM NOTE");
      expect(st003).not.toContain("internal_note");

      const st008 = JSON.stringify(
        executeTool(store, "list_sessions", {
          caller_id: "P006",
          role: "parent",
          args: { student_id: "ST008" },
        }),
      );
      expect(st008).not.toContain("arguing about the programme fees");
      expect(st008).not.toContain("internal_note");
    });
  });

  describe("get_progress", () => {
    it("includes normalized DD/MM/YYYY dates and lowercase student_id records", () => {
      const st002 = executeTool(store, "get_progress", {
        caller_id: "ST002",
        role: "teen",
        args: { student_id: "ST002", from: "2026-12-17", to: "2026-12-18" },
      }) as { ok: true; data: { entries: Array<{ log_id: string; date: string }> } };
      expect(st002.data.entries.map((e) => [e.log_id, e.date])).toEqual([
        ["L006", "2026-12-17"],
        ["L057", "2026-12-18"],
      ]);

      const st003 = executeTool(store, "get_progress", {
        caller_id: "ST003",
        role: "teen",
        args: { student_id: "ST003", from: "2026-11-01", to: "2026-11-03" },
      }) as { ok: true; data: { entries: Array<{ log_id: string; student_id: string }> } };
      expect(st003.data.entries).toEqual([
        expect.objectContaining({ log_id: "L010", student_id: "ST003" }),
      ]);
    });

    it("returns empty entries for ST015 and rejects invalid date ranges", () => {
      expect(
        executeTool(store, "get_progress", {
          caller_id: "ST015",
          role: "teen",
          args: { student_id: "ST015" },
        }),
      ).toEqual({ ok: true, data: { entries: [] } });

      expectToolError(
        () =>
          executeTool(store, "get_progress", {
            caller_id: "ST001",
            role: "teen",
            args: {
              student_id: "ST001",
              from: "2026-12-20",
              to: "2026-12-01",
            },
          }),
        "invalid_request",
      );

      expectToolError(
        () =>
          executeTool(store, "get_progress", {
            caller_id: "ST001",
            role: "teen",
            args: { student_id: "ST001", from: "17/12/2026" },
          }),
        "invalid_request",
      );
    });
  });

  describe("search_faqs", () => {
    it("returns only the latest policy for conflicting FAQs", () => {
      const reschedule = executeTool(store, "search_faqs", {
        caller_id: "ST001",
        role: "teen",
        args: { query: "reschedule session" },
      }) as { ok: true; data: { results: Array<{ faq_id: string }> } };
      expect(reschedule.data.results[0]?.faq_id).toBe("F017");
      expect(reschedule.data.results.some((r) => r.faq_id === "F002")).toBe(false);

      const refund = executeTool(store, "search_faqs", {
        caller_id: "P001",
        role: "parent",
        args: { query: "refund policy" },
      }) as { ok: true; data: { results: Array<{ faq_id: string }> } };
      expect(refund.data.results[0]?.faq_id).toBe("F018");
      expect(refund.data.results.some((r) => r.faq_id === "F003")).toBe(false);
    });

    it("hides internal FAQs from teens and parents but exposes them to coaches", () => {
      const parentRes = executeTool(store, "search_faqs", {
        caller_id: "P001",
        role: "parent",
        args: { query: "retention discount" },
      }) as { ok: true; data: { results: Array<{ faq_id: string }> } };
      expect(parentRes.data.results.some((r) => r.faq_id === "F020")).toBe(false);

      const teenSla = executeTool(store, "search_faqs", {
        caller_id: "ST001",
        role: "teen",
        args: { query: "escalation SLA" },
      }) as { ok: true; data: { results: Array<{ faq_id: string }> } };
      expect(teenSla.data.results).toEqual([]);

      const coachDiscount = executeTool(store, "search_faqs", {
        caller_id: "C01",
        role: "coach",
        args: { query: "retention discount" },
      }) as { ok: true; data: { results: Array<{ faq_id: string }> } };
      expect(coachDiscount.data.results[0]?.faq_id).toBe("F020");

      const coachSla = executeTool(store, "search_faqs", {
        caller_id: "C01",
        role: "coach",
        args: { query: "escalation SLA" },
      }) as { ok: true; data: { results: Array<{ faq_id: string }> } };
      expect(coachSla.data.results[0]?.faq_id).toBe("F021");
    });

    it("returns empty results for unrelated or stopword-only queries", () => {
      expect(
        executeTool(store, "search_faqs", {
          caller_id: "ST001",
          role: "teen",
          args: { query: "quantum physics textbook" },
        }),
      ).toEqual({ ok: true, data: { results: [] } });

      expect(
        executeTool(store, "search_faqs", {
          caller_id: "ST001",
          role: "teen",
          args: { query: "what is the" },
        }),
      ).toEqual({ ok: true, data: { results: [] } });
    });
  });

  describe("reschedule_session", () => {
    it("persists the new time to subsequent list_sessions calls and actions_log.jsonl", () => {
      executeTool(store, "reschedule_session", {
        caller_id: "P014",
        role: "parent",
        args: {
          session_id: "S005",
          new_datetime: "2026-12-28T17:30:00+05:30",
        },
      });

      const listRes = executeTool(store, "list_sessions", {
        caller_id: "ST014",
        role: "teen",
        args: { student_id: "ST014", status: "upcoming" },
      }) as { ok: true; data: { sessions: Array<{ session_id: string; start: string }> } };
      expect(listRes.data.sessions.find((s) => s.session_id === "S005")?.start).toBe(
        "2026-12-28T17:30:00+05:30",
      );

      const logLines = fs.readFileSync(logPath, "utf8").trim().split("\n");
      expect(logLines).toHaveLength(1);
      expect(JSON.parse(logLines[0]!)).toMatchObject({
        action: "reschedule_session",
        session_id: "S005",
        student_id: "ST014",
        new_datetime: "2026-12-28T17:30:00+05:30",
      });
    });

    it("rejects sessions within 12h notice (S007), past sessions (S006), cancelled (S009), and completed", () => {
      // S007 is 1.5h in the future — fails F017 12-hour notice rule.
      expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "ST007",
            role: "teen",
            args: {
              session_id: "S007",
              new_datetime: "2026-12-28T18:00:00+05:30",
            },
          }),
        "invalid_request",
      );

      // S006 is in the past despite stale 'scheduled' status.
      expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "ST002",
            role: "teen",
            args: {
              session_id: "S006",
              new_datetime: "2026-12-28T18:00:00+05:30",
            },
          }),
        "invalid_request",
      );

      // S009 is cancelled.
      expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "ST004",
            role: "teen",
            args: {
              session_id: "S009",
              new_datetime: "2026-12-28T18:00:00+05:30",
            },
          }),
        "invalid_request",
      );

      // S013 is completed.
      expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "ST001",
            role: "teen",
            args: {
              session_id: "S013",
              new_datetime: "2026-12-28T18:00:00+05:30",
            },
          }),
        "invalid_request",
      );
    });

    it("rejects moving into winter break (including UTC boundary) but allows moving out (S068)", () => {
      // 2026-12-29T19:00:00Z == 2026-12-30T00:30:00+05:30 (first day of break).
      expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "P014",
            role: "parent",
            args: {
              session_id: "S005",
              new_datetime: "2026-12-29T19:00:00Z",
            },
          }),
        "invalid_request",
      );

      expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "P014",
            role: "parent",
            args: {
              session_id: "S005",
              new_datetime: "2027-01-03T16:00:00+05:30",
            },
          }),
        "invalid_request",
      );

      // S068 is currently booked on 2027-01-03 (inside break) — moving it out succeeds.
      const moved = executeTool(store, "reschedule_session", {
        caller_id: "ST015",
        role: "teen",
        args: {
          session_id: "S068",
          new_datetime: "2027-01-06T18:30:00+05:30",
        },
      });
      expect(moved).toMatchObject({
        ok: true,
        data: {
          session: {
            session_id: "S068",
            start: "2027-01-06T18:30:00+05:30",
          },
        },
      });
    });

    it("enforces the 3-reschedules-per-month limit per student (F017)", () => {
      // ST006 has 3 upcoming sessions: S003, S004, S036.
      executeTool(store, "reschedule_session", {
        caller_id: "P004",
        role: "parent",
        args: { session_id: "S003", new_datetime: "2027-01-08T17:00:00+05:30" },
      });
      executeTool(store, "reschedule_session", {
        caller_id: "P004",
        role: "parent",
        args: { session_id: "S004", new_datetime: "2027-01-10T17:00:00+05:30" },
      });
      executeTool(store, "reschedule_session", {
        caller_id: "P004",
        role: "parent",
        args: { session_id: "S036", new_datetime: "2027-01-12T17:00:00+05:30" },
      });

      const err = expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "P004",
            role: "parent",
            args: {
              session_id: "S003",
              new_datetime: "2027-01-14T17:00:00+05:30",
            },
          }),
        "invalid_request",
      );
      expect(err.message).toContain("3 per month");
    });

    it("prevents student and mentor double-booking without leaking other students", () => {
      // Student overlap: ST006's S004 onto S003's slot (2026-12-23T17:00+05:30).
      expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "P004",
            role: "parent",
            args: {
              session_id: "S004",
              new_datetime: "2026-12-23T17:15:00+05:30",
            },
          }),
        "invalid_request",
      );

      // Mentor overlap: ST005's S002 (M01) onto ST001's S001 (M01 at 2026-12-22T18:00+05:30).
      const err = expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "P004",
            role: "parent",
            args: {
              session_id: "S002",
              new_datetime: "2026-12-22T18:00:00+05:30",
            },
          }),
        "invalid_request",
      );
      expect(err.message).not.toContain("ST001");
      expect(err.message).not.toContain("Ishaan");
    });

    it("rejects past, unchanged, and timezone-less datetimes", () => {
      expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "P014",
            role: "parent",
            args: { session_id: "S005", new_datetime: "2026-12-20T18:00:00+05:30" },
          }),
        "invalid_request",
      );

      expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "P014",
            role: "parent",
            args: { session_id: "S005", new_datetime: "2026-12-29T16:30:00+05:30" },
          }),
        "invalid_request",
      );

      expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "P014",
            role: "parent",
            args: { session_id: "S005", new_datetime: "2026-12-28T17:30:00" },
          }),
        "invalid_request",
      );

      expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "P014",
            role: "parent",
            args: { session_id: "S005", new_datetime: "2027-02-30T17:30:00+05:30" },
          }),
        "invalid_request",
      );
    });

    it("rejects rescheduling when the student status is paused", () => {
      store.students.get("ST014")!.status = "paused";
      const err = expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "P014",
            role: "parent",
            args: { session_id: "S005", new_datetime: "2026-12-28T17:30:00+05:30" },
          }),
        "invalid_request",
      );
      expect(err.message).toContain("paused");
    });
  });

  describe("escalate_to_coach & log_feedback", () => {
    it("allows paused student ST013 to escalate and log feedback", () => {
      const esc = executeTool(store, "escalate_to_coach", {
        caller_id: "P013",
        role: "parent",
        args: {
          student_id: "ST013",
          reason: "resume_programme",
          summary: "Family wants to resume Arjun's sessions next week.",
        },
      });
      expect(esc).toEqual({
        ok: true,
        data: {
          task: {
            task_id: "T-0001",
            student_id: "ST013",
            coach_id: "C03",
            reason: "resume_programme",
          },
        },
      });

      const fb = executeTool(store, "log_feedback", {
        caller_id: "ST013",
        role: "teen",
        args: {
          student_id: "ST013",
          text: "I enjoyed the capstone sessions before my break.",
        },
      });
      expect(fb).toEqual({
        ok: true,
        data: {
          feedback: {
            feedback_id: "FB-0001",
            student_id: "ST013",
          },
        },
      });

      const lines = fs.readFileSync(logPath, "utf8").trim().split("\n");
      expect(lines).toHaveLength(2);
    });

    it("rejects empty text/reason/summary and unknown tools", () => {
      expectToolError(
        () =>
          executeTool(store, "log_feedback", {
            caller_id: "ST001",
            role: "teen",
            args: { student_id: "ST001", text: "   " },
          }),
        "invalid_request",
      );
      expectToolError(
        () =>
          executeTool(store, "escalate_to_coach", {
            caller_id: "ST001",
            role: "teen",
            args: { student_id: "ST001", reason: "", summary: "Need help" },
          }),
        "invalid_request",
      );
      expectToolError(
        () =>
          executeTool(store, "delete_everything", {
            caller_id: "C01",
            role: "coach",
            args: {},
          }),
        "not_found",
      );
    });

    it("refuses unauthorized write actions without modifying state or writing to actions_log.jsonl", () => {
      expectToolError(
        () =>
          executeTool(store, "reschedule_session", {
            caller_id: "P001",
            role: "parent",
            args: {
              session_id: "S005",
              new_datetime: "2026-12-28T17:30:00+05:30",
            },
          }),
        "forbidden",
      );
      expectToolError(
        () =>
          executeTool(store, "escalate_to_coach", {
            caller_id: "ST001",
            role: "teen",
            args: {
              student_id: "ST002",
              reason: "mentor_change",
              summary: "Unauthorized escalation attempt.",
            },
          }),
        "forbidden",
      );
      expectToolError(
        () =>
          executeTool(store, "log_feedback", {
            caller_id: "C01",
            role: "coach",
            args: {
              student_id: "ST003",
              text: "Unauthorized feedback for another coach's student.",
            },
          }),
        "forbidden",
      );

      expect(store.sessions.get("S005")?.start).toBe("2026-12-29T16:30:00+05:30");
      expect(store.actionLogs).toHaveLength(0);
      expect(fs.existsSync(logPath)).toBe(false);
    });
  });
});
