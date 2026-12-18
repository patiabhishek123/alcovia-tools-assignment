import type { DataStore } from "./store.js";
import {
  ToolError,
  type Role,
  type SessionRecord,
  type StudentRecord,
} from "./types.js";

const VALID_ROLES = new Set<Role>(["teen", "parent", "coach"]);

export interface AuthenticatedCaller {
  readonly callerId: string;
  readonly role: Role;
  readonly allowedStudentIds: ReadonlySet<string>;
}

function isRole(value: unknown): value is Role {
  return typeof value === "string" && VALID_ROLES.has(value as Role);
}

/** Validates caller identity against the store for the claimed role. */
export function resolveCaller(
  store: DataStore,
  callerId: unknown,
  role: unknown,
): AuthenticatedCaller {
  if (!isRole(role)) {
    throw new ToolError(
      "invalid_request",
      "Invalid role. Expected one of: teen, parent, coach.",
    );
  }

  if (typeof callerId !== "string" || callerId.trim().length === 0) {
    throw new ToolError(
      "invalid_request",
      "caller_id must be a non-empty string.",
    );
  }

  const id = callerId.trim();

  if (role === "teen") {
    const student = store.students.get(id);
    if (!student) {
      throw new ToolError(
        "forbidden",
        "Caller identity is not recognized for role 'teen'.",
      );
    }
    return {
      callerId: id,
      role,
      allowedStudentIds: new Set([student.student_id]),
    };
  }

  if (role === "parent") {
    const parent = store.parents.get(id);
    if (!parent) {
      throw new ToolError(
        "forbidden",
        "Caller identity is not recognized for role 'parent'.",
      );
    }
    const allowed = new Set(
      parent.student_ids.filter((sid) => store.students.has(sid)),
    );
    return { callerId: id, role, allowedStudentIds: allowed };
  }

  const coach = store.coaches.get(id);
  if (!coach) {
    throw new ToolError(
      "forbidden",
      "Caller identity is not recognized for role 'coach'.",
    );
  }
  const allowed = new Set(
    coach.student_ids.filter((sid) => store.students.has(sid)),
  );
  return { callerId: id, role, allowedStudentIds: allowed };
}

/** Checks whether the caller is authorized to access or act for a student. */
export function canAccessStudent(
  caller: AuthenticatedCaller,
  studentId: string,
): boolean {
  return caller.allowedStudentIds.has(studentId);
}

/** Returns all students the caller is authorized to access, in dataset order. */
export function getAllowedStudents(
  store: DataStore,
  caller: AuthenticatedCaller,
): StudentRecord[] {
  const result: StudentRecord[] = [];
  for (const student of store.students.values()) {
    if (caller.allowedStudentIds.has(student.student_id)) {
      result.push(student);
    }
  }
  return result;
}

/** Authorizes access to a specific student, throwing not_found or forbidden on failure. */
export function requireStudentAccess(
  store: DataStore,
  caller: AuthenticatedCaller,
  studentId: unknown,
): StudentRecord {
  if (typeof studentId !== "string" || studentId.trim().length === 0) {
    throw new ToolError(
      "invalid_request",
      "student_id must be a non-empty string.",
    );
  }

  const normalizedId = studentId.trim().toUpperCase();
  const student = store.students.get(normalizedId);
  if (!student) {
    throw new ToolError("not_found", `Student '${normalizedId}' was not found.`);
  }

  if (!canAccessStudent(caller, student.student_id)) {
    throw new ToolError(
      "forbidden",
      `You do not have permission to access student '${student.student_id}'.`,
    );
  }

  return student;
}

/** Authorizes access to a session via its owning student without leaking session details. */
export function requireSessionAccess(
  store: DataStore,
  caller: AuthenticatedCaller,
  sessionId: unknown,
): { session: SessionRecord; student: StudentRecord } {
  if (typeof sessionId !== "string" || sessionId.trim().length === 0) {
    throw new ToolError(
      "invalid_request",
      "session_id must be a non-empty string.",
    );
  }

  const normalizedId = sessionId.trim().toUpperCase();
  const session = store.sessions.get(normalizedId);
  if (!session) {
    throw new ToolError("not_found", `Session '${normalizedId}' was not found.`);
  }

  const student = store.students.get(session.student_id);
  if (!student || !canAccessStudent(caller, session.student_id)) {
    throw new ToolError(
      "forbidden",
      `You do not have permission to access session '${session.session_id}'.`,
    );
  }

  return { session, student };
}

/** Only coaches may view internal-audience FAQ entries (e.g., F020, F021). */
export function canSeeInternalFaqs(caller: AuthenticatedCaller): boolean {
  return caller.role === "coach";
}
