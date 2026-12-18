import {
  canSeeInternalFaqs,
  getAllowedStudents,
  requireSessionAccess,
  requireStudentAccess,
  resolveCaller,
  type AuthenticatedCaller,
} from "./auth.js";
import { validateReschedule } from "./policy.js";
import {
  normalizeDateToIso,
  toPublicFaq,
  toPublicProgressEntry,
  toPublicSession,
  toPublicStudent,
  type DataStore,
} from "./store.js";
import {
  ToolError,
  ok,
  type RawFaq,
  type ToolResponse,
} from "./types.js";

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "can",
  "do",
  "does",
  "for",
  "from",
  "get",
  "have",
  "how",
  "i",
  "if",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "our",
  "that",
  "the",
  "there",
  "this",
  "to",
  "we",
  "what",
  "when",
  "where",
  "which",
  "who",
  "will",
  "with",
]);

function stemToken(token: string): string {
  if (token.length > 4 && token.endsWith("es") && /(ch|sh|x|z|s)es$/.test(token)) {
    return token.slice(0, -2);
  }
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function tokenize(text: string): string[] {
  const raw = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return raw.filter((t) => !STOPWORDS.has(t)).map(stemToken);
}

function scoreFaq(faq: RawFaq, queryLower: string, queryTokens: string[]): number {
  if (queryTokens.length === 0) return 0;

  const questionLower = faq.question.toLowerCase();
  const questionTokens = tokenize(faq.question);
  const answerTokens = tokenize(faq.answer);
  const qSet = new Set(questionTokens);
  const aSet = new Set(answerTokens);

  let score = 0;
  let matchedAnyToken = false;

  if (queryLower.length >= 3 && questionLower.includes(queryLower)) {
    score += 10;
    matchedAnyToken = true;
  }

  for (const token of queryTokens) {
    if (qSet.has(token)) {
      score += 3;
      matchedAnyToken = true;
    } else if (
      token.length >= 4 &&
      questionTokens.some((qt) => qt.startsWith(token) || token.startsWith(qt))
    ) {
      score += 2;
      matchedAnyToken = true;
    } else if (aSet.has(token)) {
      score += 1;
      matchedAnyToken = true;
    }
  }

  return matchedAnyToken ? score : 0;
}

function requireNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ToolError(
      "invalid_request",
      `${fieldName} must be a non-empty string.`,
    );
  }
  return value.trim();
}

function parseOptionalIsoDate(
  value: unknown,
  fieldName: string,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    throw new ToolError(
      "invalid_request",
      `${fieldName} must be a valid date in YYYY-MM-DD format.`,
    );
  }
  try {
    return normalizeDateToIso(value);
  } catch {
    throw new ToolError(
      "invalid_request",
      `${fieldName} must be a valid calendar date in YYYY-MM-DD format.`,
    );
  }
}

type ToolHandler = (
  store: DataStore,
  caller: AuthenticatedCaller,
  args: Record<string, unknown>,
) => unknown;

export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  list_students(store, caller, args) {
    const allowed = getAllowedStudents(store, caller);
    let filtered = allowed;

    if (args.name !== undefined && args.name !== null) {
      if (typeof args.name !== "string") {
        throw new ToolError("invalid_request", "name must be a string.");
      }
      const needle = args.name.trim().replace(/\s+/g, " ").toLowerCase();
      if (needle.length > 0) {
        filtered = allowed.filter((s) => s.normalized_name.includes(needle));
      }
    }

    return { students: filtered.map(toPublicStudent) };
  },

  get_roadmap(store, caller, args) {
    const student = requireStudentAccess(store, caller, args.student_id);
    const roadmap = store.roadmaps.get(student.student_id);
    if (!roadmap) {
      throw new ToolError(
        "not_found",
        `No roadmap has been created yet for student '${student.student_id}' (joined ${student.joined_on}).`,
      );
    }
    return structuredClone(roadmap);
  },

  list_sessions(store, caller, args) {
    const student = requireStudentAccess(store, caller, args.student_id);

    let statusFilter: "upcoming" | "past" | undefined;
    if (args.status !== undefined && args.status !== null) {
      if (args.status !== "upcoming" && args.status !== "past") {
        throw new ToolError(
          "invalid_request",
          "status must be 'upcoming', 'past', or omitted.",
        );
      }
      statusFilter = args.status;
    }

    const sessions = [...store.sessions.values()]
      .filter((s) => s.student_id === student.student_id)
      .filter((s) => {
        if (statusFilter === "upcoming") {
          return s.start_ms >= store.nowMs && s.status !== "cancelled";
        }
        if (statusFilter === "past") {
          return s.start_ms < store.nowMs;
        }
        return true;
      })
      .sort((a, b) => a.start_ms - b.start_ms || a.session_id.localeCompare(b.session_id));

    return { sessions: sessions.map(toPublicSession) };
  },

  get_progress(store, caller, args) {
    const student = requireStudentAccess(store, caller, args.student_id);
    const from = parseOptionalIsoDate(args.from, "from");
    const to = parseOptionalIsoDate(args.to, "to");

    if (from && to && from > to) {
      throw new ToolError(
        "invalid_request",
        "'from' date must not be after 'to' date.",
      );
    }

    const entries = store.progressLogs
      .filter((entry) => entry.student_id === student.student_id)
      .filter((entry) => {
        if (from && entry.date < from) return false;
        if (to && entry.date > to) return false;
        return true;
      })
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) || a.log_id.localeCompare(b.log_id),
      );

    return { entries: entries.map(toPublicProgressEntry) };
  },

  search_faqs(store, caller, args) {
    const query = requireNonEmptyString(args.query, "query");
    const queryLower = query.toLowerCase();
    const queryTokens = [...new Set(tokenize(query))];
    const includeInternal = canSeeInternalFaqs(caller);

    const ranked = store.faqs
      .filter((faq) => includeInternal || faq.audience === "all")
      .map((faq) => ({
        faq,
        score: scoreFaq(faq, queryLower, queryTokens),
      }))
      .filter((item) => item.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.faq.updated_at.localeCompare(a.faq.updated_at) ||
          a.faq.faq_id.localeCompare(b.faq.faq_id),
      );

    return { results: ranked.map((item) => toPublicFaq(item.faq)) };
  },

  reschedule_session(store, caller, args) {
    const { session, student } = requireSessionAccess(
      store,
      caller,
      args.session_id,
    );
    const rawNewDatetime = requireNonEmptyString(
      args.new_datetime,
      "new_datetime",
    );

    const { newStart, newStartMs } = validateReschedule(
      store,
      student,
      session,
      rawNewDatetime,
    );

    const oldDatetime = session.start;
    session.start = newStart;
    session.start_ms = newStartMs;

    store.appendAction({
      action: "reschedule_session",
      timestamp: store.meta.now,
      caller_id: caller.callerId,
      role: caller.role,
      session_id: session.session_id,
      student_id: student.student_id,
      old_datetime: oldDatetime,
      new_datetime: newStart,
    });

    return { session: toPublicSession(session) };
  },

  escalate_to_coach(store, caller, args) {
    const student = requireStudentAccess(store, caller, args.student_id);
    const reason = requireNonEmptyString(args.reason, "reason");
    const summary = requireNonEmptyString(args.summary, "summary");
    const task_id = store.nextTaskId();

    store.appendAction({
      action: "escalate_to_coach",
      timestamp: store.meta.now,
      caller_id: caller.callerId,
      role: caller.role,
      task_id,
      student_id: student.student_id,
      coach_id: student.coach_id,
      reason,
      summary,
    });

    return {
      task: {
        task_id,
        student_id: student.student_id,
        coach_id: student.coach_id,
        reason,
      },
    };
  },

  log_feedback(store, caller, args) {
    const student = requireStudentAccess(store, caller, args.student_id);
    const text = requireNonEmptyString(args.text, "text");
    const feedback_id = store.nextFeedbackId();

    store.appendAction({
      action: "log_feedback",
      timestamp: store.meta.now,
      caller_id: caller.callerId,
      role: caller.role,
      feedback_id,
      student_id: student.student_id,
      text,
    });

    return {
      feedback: {
        feedback_id,
        student_id: student.student_id,
      },
    };
  },
};

export function executeTool(
  store: DataStore,
  toolName: string,
  body: unknown,
): ToolResponse<unknown> {
  const handler = Object.hasOwn(TOOL_HANDLERS, toolName)
    ? TOOL_HANDLERS[toolName]
    : undefined;
  if (!handler) {
    throw new ToolError("not_found", `Unknown tool '${toolName}'.`);
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ToolError(
      "invalid_request",
      "Request body must be a JSON object with caller_id, role, and args.",
    );
  }

  const record = body as Record<string, unknown>;
  const caller = resolveCaller(store, record.caller_id, record.role);

  const rawArgs = record.args === undefined ? {} : record.args;
  if (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs)) {
    throw new ToolError("invalid_request", "args must be a JSON object.");
  }

  return ok(handler(store, caller, rawArgs as Record<string, unknown>));
}
