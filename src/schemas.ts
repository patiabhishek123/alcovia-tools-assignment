import type { ToolDefinition } from "./types.js";

/** Tool descriptors served at GET /tools, written for an LLM deciding when and how to call each tool. */
export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "list_students",
    description:
      "Lists the students the authenticated caller is allowed to view or act for (a teen sees only themselves, a parent sees only their linked children, a coach sees only their assigned students). Call this first whenever the user refers to a student by name or does not provide a student_id. If multiple students match a name, ask the user which student they mean instead of guessing. Returns an empty list when no authorized student matches. Errors: invalid_request (bad input), forbidden (unrecognized caller/role).",
    input_schema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description:
            "Optional case-insensitive partial or full student name filter (leading/trailing spaces are ignored). Omit to list all students the caller can access.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_roadmap",
    description:
      "Returns a student's goals and milestones with status ('done', 'in_progress', 'not_started'), due dates, and the roadmap's updated_at date. Call this when asked about goals, milestones, or what is left on a student's plan. Note: the roadmap may be older than recent progress logs—cross-check with get_progress when answering whether a milestone is complete or pending. Errors: not_found (unknown student or student has no roadmap yet, e.g., newly joined), forbidden (caller cannot access this student), invalid_request (missing/invalid student_id).",
    input_schema: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "The student ID (e.g., 'ST001').",
        },
      },
      required: ["student_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_sessions",
    description:
      "Lists mentor sessions for a student, sorted earliest first. Call this to answer questions about next, upcoming, past, or cancelled sessions, or to look up a session_id before calling reschedule_session. Filtering uses the service's current time and compares timestamps across timezones. When status is 'upcoming', cancelled and past sessions are excluded; omit status to see the full history including cancelled sessions. Private internal notes are never returned, and summary may be null—do not invent session notes when summary is null. Errors: forbidden (caller cannot access this student), not_found (unknown student_id), invalid_request (bad arguments).",
    input_schema: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "The student ID (e.g., 'ST001').",
        },
        status: {
          type: "string",
          enum: ["upcoming", "past"],
          description:
            "Optional filter: 'upcoming' (scheduled future sessions only, excluding cancelled), 'past' (sessions before now), or omit to return all sessions including cancelled.",
        },
      },
      required: ["student_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_progress",
    description:
      "Returns dated coach progress log entries for a student, sorted earliest first, with inclusive 'from' and 'to' date bounds. Call this for updates on recent progress, missed tasks, or to cross-check the latest status against get_roadmap. Dates are normalized to YYYY-MM-DD. Returns an empty entries list if the student has no logs in the range (including newly joined students). Errors: forbidden (caller cannot access this student), not_found (unknown student_id), invalid_request (non-ISO date, invalid calendar date, or from > to).",
    input_schema: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "The student ID (e.g., 'ST001').",
        },
        from: {
          type: "string",
          format: "date",
          description: "Optional inclusive start date in YYYY-MM-DD format.",
        },
        to: {
          type: "string",
          format: "date",
          description: "Optional inclusive end date in YYYY-MM-DD format.",
        },
      },
      required: ["student_id"],
      additionalProperties: false,
    },
  },
  {
    name: "search_faqs",
    description:
      "Searches Alcovia program FAQs and policies (rescheduling rules, refunds, session length, workshops, winter break, payments, support hours, etc.). When policy entries have been updated, only the most recent entry is returned. Internal-only FAQs are automatically excluded for teen and parent callers. If results is empty, the FAQ dataset does not answer the question—say so rather than guessing. Errors: invalid_request (empty/non-string query), forbidden (unrecognized caller/role).",
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "A natural-language question or keywords to search for (e.g., 'how long is a mentor session').",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "reschedule_session",
    description:
      "Moves an upcoming scheduled session to a new date and time and records the action in the audit log. Call list_sessions first to get the exact session_id and confirm the slot. Enforces current program policies: student must not be paused; session must be scheduled and in the future (not completed, cancelled, or past); at least 12 hours' notice before the current start time; maximum 3 reschedules per student per calendar month; new time must be in the future, include an explicit timezone offset, not fall within winter break (2026-12-30 to 2027-01-03 IST, inclusive), and not overlap another non-cancelled session for the same student or mentor. Moving an existing session out of winter break is allowed if all other rules pass. Errors: forbidden (caller cannot act for the session's student), not_found (unknown session_id), invalid_request (policy violation or malformed datetime—explain the reason to the user).",
    input_schema: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The ID of the session to move (e.g., 'S005').",
        },
        new_datetime: {
          type: "string",
          format: "date-time",
          description:
            "New start time as an ISO-8601 datetime WITH explicit timezone offset (e.g., '2026-12-28T17:30:00+05:30' or '...Z').",
        },
      },
      required: ["session_id", "new_datetime"],
      additionalProperties: false,
    },
  },
  {
    name: "escalate_to_coach",
    description:
      "Creates a follow-up task for the student's assigned coach and logs the action. Use this when a request requires human action—such as changing a mentor, pausing or resuming the program, refund questions, or policy exceptions (including when reschedule_session is refused). Allowed for paused students as well as active students. Write a concise, factual summary based only on what the caller asked. Errors: forbidden (caller cannot act for this student), not_found (unknown student_id), invalid_request (empty reason or summary).",
    input_schema: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "The student ID (e.g., 'ST009').",
        },
        reason: {
          type: "string",
          description:
            "Short category or reason code (e.g., 'mentor_change', 'reschedule_exception', 'resume_programme', 'billing').",
        },
        summary: {
          type: "string",
          description:
            "Clear, factual description of what the caller needs from the coach and any relevant constraints or preferences.",
        },
      },
      required: ["student_id", "reason", "summary"],
      additionalProperties: false,
    },
  },
  {
    name: "log_feedback",
    description:
      "Records feedback, suggestions, or a complaint about the program on behalf of a student and logs the action. Use this when a teen, parent, or coach shares feedback about a session, workshop, mentor, or experience. Allowed for paused students as well as active students. Pass the feedback text accurately without adding speculation. Errors: forbidden (caller cannot act for this student), not_found (unknown student_id), invalid_request (empty text).",
    input_schema: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "The student ID (e.g., 'ST010').",
        },
        text: {
          type: "string",
          description: "The feedback or complaint text to record.",
        },
      },
      required: ["student_id", "text"],
      additionalProperties: false,
    },
  },
];
