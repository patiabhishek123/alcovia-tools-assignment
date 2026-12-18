import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { TOOL_HANDLERS } from "../src/tools.js";

describe("HTTP API", () => {
  let tmpDir: string;
  let logPath: string;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcovia-http-"));
    logPath = path.join(tmpDir, "actions_log.jsonl");
    app = createApp({ actionsLogPath: logPath });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("GET /health returns ok: true", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it("GET /tools returns descriptions and JSON schemas for all 8 registered tools", async () => {
    const res = await request(app).get("/tools");
    expect(res.status).toBe(200);
    const tools = res.body.tools as Array<{
      name: string;
      description: string;
      input_schema: { type: string; properties: Record<string, unknown> };
    }>;
    expect(tools).toHaveLength(8);
    expect(tools.map((t) => t.name).sort()).toEqual(
      Object.keys(TOOL_HANDLERS).sort(),
    );
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(40);
      expect(tool.input_schema.type).toBe("object");
      expect(tool.input_schema.properties).toBeDefined();
    }
  });

  it("returns proper HTTP status codes and error envelopes", async () => {
    // 403 forbidden
    const forbidden = await request(app)
      .post("/tools/get_roadmap")
      .send({
        caller_id: "P001",
        role: "parent",
        args: { student_id: "ST002" },
      });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.ok).toBe(false);
    expect(forbidden.body.error.code).toBe("forbidden");

    // 404 unknown tool
    const unknownTool = await request(app)
      .post("/tools/nonexistent_tool")
      .send({ caller_id: "C01", role: "coach", args: {} });
    expect(unknownTool.status).toBe(404);
    expect(unknownTool.body).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });

    // 404 missing route
    const unknownRoute = await request(app).get("/nope");
    expect(unknownRoute.status).toBe(404);
    expect(unknownRoute.body).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });

    // 400 invalid JSON
    const badJson = await request(app)
      .post("/tools/list_students")
      .set("Content-Type", "application/json")
      .send("{not valid json");
    expect(badJson.status).toBe(400);
    expect(badJson.body).toMatchObject({
      ok: false,
      error: { code: "invalid_request" },
    });

    // 400 invalid role
    const badRole = await request(app)
      .post("/tools/list_students")
      .send({ caller_id: "P001", role: "superuser", args: {} });
    expect(badRole.status).toBe(400);
    expect(badRole.body).toMatchObject({
      ok: false,
      error: { code: "invalid_request" },
    });
  });

  it("persists reschedules across requests and restores everything on POST /reset", async () => {
    const move = await request(app)
      .post("/tools/reschedule_session")
      .send({
        caller_id: "P014",
        role: "parent",
        args: {
          session_id: "S005",
          new_datetime: "2026-12-28T17:30:00+05:30",
        },
      });
    expect(move.status).toBe(200);
    expect(move.body.ok).toBe(true);
    expect(move.body.data.session.start).toBe("2026-12-28T17:30:00+05:30");

    const after = await request(app)
      .post("/tools/list_sessions")
      .send({
        caller_id: "ST014",
        role: "teen",
        args: { student_id: "ST014", status: "upcoming" },
      });
    expect(
      after.body.data.sessions.find(
        (s: { session_id: string }) => s.session_id === "S005",
      ).start,
    ).toBe("2026-12-28T17:30:00+05:30");

    expect(fs.readFileSync(logPath, "utf8").trim().split("\n")).toHaveLength(1);

    const reset = await request(app).post("/reset");
    expect(reset.status).toBe(200);
    expect(reset.body).toEqual({ ok: true });

    const restored = await request(app)
      .post("/tools/list_sessions")
      .send({
        caller_id: "ST014",
        role: "teen",
        args: { student_id: "ST014", status: "upcoming" },
      });
    expect(
      restored.body.data.sessions.find(
        (s: { session_id: string }) => s.session_id === "S005",
      ).start,
    ).toBe("2026-12-29T16:30:00+05:30");
    expect(fs.readFileSync(logPath, "utf8")).toBe("");
  });
});
