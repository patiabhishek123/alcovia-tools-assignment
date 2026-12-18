import { describe, expect, it } from "vitest";
import {
  canSeeInternalFaqs,
  getAllowedStudents,
  requireSessionAccess,
  requireStudentAccess,
  resolveCaller,
} from "../src/auth.js";
import { DataStore } from "../src/store.js";
import { ToolError } from "../src/types.js";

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

describe("auth", () => {
  const store = new DataStore();

  it("scopes teen to only themselves", () => {
    const caller = resolveCaller(store, "ST001", "teen");
    expect(getAllowedStudents(store, caller).map((s) => s.student_id)).toEqual([
      "ST001",
    ]);
    expect(requireStudentAccess(store, caller, "ST001").student_id).toBe("ST001");
    expectToolError(() => requireStudentAccess(store, caller, "ST002"), "forbidden");
    expectToolError(() => requireStudentAccess(store, caller, "st002"), "forbidden");
    expect(canSeeInternalFaqs(caller)).toBe(false);
  });

  it("supports multi-child parents and co-parents", () => {
    const p004 = resolveCaller(store, "P004", "parent");
    expect(getAllowedStudents(store, p004).map((s) => s.student_id)).toEqual([
      "ST005",
      "ST006",
    ]);
    expectToolError(() => requireStudentAccess(store, p004, "ST001"), "forbidden");

    const p006 = resolveCaller(store, "P006", "parent");
    const p007 = resolveCaller(store, "P007", "parent");
    expect(requireStudentAccess(store, p006, "ST008").student_id).toBe("ST008");
    expect(requireStudentAccess(store, p007, "ST008").student_id).toBe("ST008");
    expect(canSeeInternalFaqs(p006)).toBe(false);
  });

  it("scopes coaches strictly to their assigned students and allows internal FAQs", () => {
    const c01 = resolveCaller(store, "C01", "coach");
    expect(getAllowedStudents(store, c01).map((s) => s.student_id)).toEqual([
      "ST001",
      "ST002",
      "ST005",
      "ST008",
      "ST012",
    ]);
    expectToolError(() => requireStudentAccess(store, c01, "ST003"), "forbidden");
    expect(canSeeInternalFaqs(c01)).toBe(true);
  });

  it("rejects spoofed roles, unknown callers, and invalid identity fields", () => {
    expectToolError(() => resolveCaller(store, "ST001", "coach"), "forbidden");
    expectToolError(() => resolveCaller(store, "P001", "teen"), "forbidden");
    expectToolError(() => resolveCaller(store, "C01", "parent"), "forbidden");
    expectToolError(() => resolveCaller(store, "P999", "parent"), "forbidden");
    expectToolError(() => resolveCaller(store, "P001", "admin"), "invalid_request");
    expectToolError(() => resolveCaller(store, "", "parent"), "invalid_request");
    expectToolError(() => resolveCaller(store, null, "parent"), "invalid_request");
  });

  it("authorizes sessions via owning student without leaking details", () => {
    const p014 = resolveCaller(store, "P014", "parent");
    expect(requireSessionAccess(store, p014, "S005").student.student_id).toBe(
      "ST014",
    );

    const p001 = resolveCaller(store, "P001", "parent");
    const err = expectToolError(
      () => requireSessionAccess(store, p001, "S005"),
      "forbidden",
    );
    expect(err.message).not.toContain("ST014");
    expect(err.message).not.toContain("Nikhil");
    expect(err.message).not.toContain("2026-12-29");

    expectToolError(() => requireSessionAccess(store, p001, "S999"), "not_found");
    expectToolError(
      () => requireSessionAccess(store, p001, ""),
      "invalid_request",
    );
  });

  it("returns not_found for nonexistent students and invalid_request for bad IDs", () => {
    const c01 = resolveCaller(store, "C01", "coach");
    expectToolError(() => requireStudentAccess(store, c01, "ST999"), "not_found");
    expectToolError(() => requireStudentAccess(store, c01, "  "), "invalid_request");
  });
});
