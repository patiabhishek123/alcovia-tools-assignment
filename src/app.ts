import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { TOOL_DEFINITIONS } from "./schemas.js";
import { DataStore, type StoreOptions } from "./store.js";
import { executeTool } from "./tools.js";
import { fail, ToolError, type ErrorCode } from "./types.js";

function statusForErrorCode(code: ErrorCode): number {
  switch (code) {
    case "forbidden":
      return 403;
    case "not_found":
      return 404;
    case "needs_clarification":
      return 409;
    case "invalid_request":
      return 400;
  }
}

/** Creates and configures the Express application. */
export function createApp(options: StoreOptions = {}): Express {
  const store = new DataStore(options);
  const app = express();
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/tools", (_req, res) => {
    res.json({ tools: TOOL_DEFINITIONS });
  });

  app.post("/tools/:toolName", (req: Request, res: Response) => {
    const rawName = req.params.toolName;
    const toolName = Array.isArray(rawName) ? rawName[0] ?? "" : rawName;
    try {
      const response = executeTool(store, toolName, req.body);
      res.json(response);
    } catch (err) {
      if (err instanceof ToolError) {
        res.status(statusForErrorCode(err.code)).json(fail(err.code, err.message));
        return;
      }
      res.status(500).json(fail("invalid_request", "Internal server error."));
    }
  });

  app.post("/reset", (_req, res) => {
    store.reset();
    res.json({ ok: true });
  });

  app.use((_req, res) => {
    res.status(404).json(fail("not_found", "Route not found."));
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (
      err instanceof SyntaxError &&
      "status" in err &&
      (err as { status?: unknown }).status === 400
    ) {
      res
        .status(400)
        .json(fail("invalid_request", "Request body must be valid JSON."));
      return;
    }
    res.status(500).json(fail("invalid_request", "Internal server error."));
  });

  return app;
}
