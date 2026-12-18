export type Role = "teen" | "parent" | "coach";

export type ErrorCode =
  | "forbidden"
  | "not_found"
  | "invalid_request"
  | "needs_clarification";

export interface ToolErrorBody {
  code: ErrorCode;
  message: string;
}

export interface ToolSuccess<T> {
  ok: true;
  data: T;
}

export interface ToolFailure {
  ok: false;
  error: ToolErrorBody;
}

export type ToolResponse<T> = ToolSuccess<T> | ToolFailure;

export interface ToolRequest {
  caller_id: string;
  role: Role;
  args: Record<string, unknown>;
}

export class ToolError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ToolError";
  }
}

export function ok<T>(data: T): ToolSuccess<T> {
  return { ok: true, data };
}

export function fail(code: ErrorCode, message: string): ToolFailure {
  return { ok: false, error: { code, message } };
}

// --- Raw dataset shapes (data/*.json) ---

export interface MetaData {
  now: string;
  timezone: string;
  note?: string;
}

export type StudentStatus = "active" | "paused";

export interface RawStudent {
  student_id: string;
  name: string;
  grade: number;
  coach_id: string;
  parent_ids: string[];
  status: StudentStatus;
  joined_on: string;
  phone: string;
}

export interface Parent {
  parent_id: string;
  name: string;
  student_ids: string[];
  phone: string;
  email: string;
}

export interface Coach {
  coach_id: string;
  name: string;
  email: string;
  student_ids: string[];
}

export type MilestoneStatus = "done" | "in_progress" | "not_started";

export interface Milestone {
  milestone_id: string;
  title: string;
  status: MilestoneStatus;
  due_date: string;
}

export interface Goal {
  goal_id: string;
  title: string;
  milestones: Milestone[];
}

export interface Roadmap {
  student_id: string;
  updated_at: string;
  goals: Goal[];
}

export type SessionStatus = "scheduled" | "completed" | "cancelled";

export interface RawSession {
  session_id: string;
  student_id: string;
  mentor_id: string;
  mentor_name: string;
  type: string;
  start: string;
  duration_min: number;
  status: SessionStatus;
  internal_note: string | null;
  summary_for_family: string | null;
}

export interface RawProgressLog {
  log_id: string;
  student_id: string;
  date: string;
  text: string;
  logged_by: string;
}

export type FaqAudience = "all" | "internal";

export interface RawFaq {
  faq_id: string;
  question: string;
  answer: string;
  category: string;
  updated_at: string;
  audience: FaqAudience;
}

// --- Normalized internal records ---

export interface StudentRecord extends RawStudent {
  name: string;
  normalized_name: string;
}

export interface SessionRecord extends RawSession {
  start_ms: number;
}

export interface ProgressLogRecord extends RawProgressLog {
  student_id: string;
  date: string; // normalized YYYY-MM-DD
}

// --- Public tool output shapes (matching data/sample_calls.json) ---

export interface PublicStudent {
  student_id: string;
  name: string;
  grade: number;
  coach_id: string;
  status: StudentStatus;
}

export interface PublicSession {
  session_id: string;
  student_id: string;
  type: string;
  mentor_name: string;
  start: string;
  duration_min: number;
  status: SessionStatus;
  summary: string | null;
}

export interface PublicProgressEntry {
  log_id: string;
  student_id: string;
  date: string;
  text: string;
}

export interface PublicFaq {
  faq_id: string;
  question: string;
  answer: string;
  updated_at: string;
}

export interface EscalationTask {
  task_id: string;
  student_id: string;
  coach_id: string;
  reason: string;
}

export interface FeedbackReceipt {
  feedback_id: string;
  student_id: string;
}

// --- Action log shapes (actions_log.jsonl) ---

export interface RescheduleActionLog {
  action: "reschedule_session";
  timestamp: string;
  caller_id: string;
  role: Role;
  session_id: string;
  student_id: string;
  old_datetime: string;
  new_datetime: string;
}

export interface EscalateActionLog {
  action: "escalate_to_coach";
  timestamp: string;
  caller_id: string;
  role: Role;
  task_id: string;
  student_id: string;
  coach_id: string;
  reason: string;
  summary: string;
}

export interface FeedbackActionLog {
  action: "log_feedback";
  timestamp: string;
  caller_id: string;
  role: Role;
  feedback_id: string;
  student_id: string;
  text: string;
}

export type ActionLogEntry =
  | RescheduleActionLog
  | EscalateActionLog
  | FeedbackActionLog;

// --- GET /tools descriptor ---

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}
