# Alcovia Assistant Tool Layer

HTTP service exposing the 8 assistant tools, LLM-facing tool schemas, and state reset endpoint with centralized authorization and policy enforcement.

## Run & Test

```bash
npm install && npm start   # starts on http://localhost:3000 (override with PORT)
```

| Command | Purpose |
|---|---|
| `npm run test` | Run the Vitest suite (`tests/`) |
| `npm run typecheck` | Strict TypeScript check (`tsc --noEmit`) |
| `npm run build` | Compile to `dist/` |

**Endpoints:** `GET /tools` · `POST /tools/<tool_name>` · `POST /reset` · `GET /health`

## Data Findings (`data/`)

- **Clock:** `meta.json` sets `now = 2026-12-21T10:00:00+05:30` (`Asia/Kolkata`); all logic uses this instead of the system clock.
- **Students & links:** `ST011` has leading space/lowercase (`" aarav khanna"`), colliding with `ST003` (`Aarav Mehta`) on `"Aarav"`. `P004` has two children (`ST005`, `ST006`); `ST008` has two parents (`P006`, `P007`). `ST013` is `paused` (no upcoming sessions). `ST015` joined `2026-12-14` with no roadmap and no progress logs.
- **Sessions:** `S057` is duplicated. `S007` (`2026-12-21T06:00:00Z` = `11:30+05:30`, 1.5h away) and `S008` use UTC `Z`. `S006` is in the past with a stale `scheduled` status. `S009` is `cancelled`. `S068` (`2027-01-03`) sits inside the winter break. `S011` has `null` note/summary. `S012` contains a sensitive family note (`"Do not share with family"`). `S010` contains a prompt injection in `internal_note`.
- **Progress logs:** `L006`, `L023`, `L042` use `DD/MM/YYYY`; `L010` has lowercase `student_id: "st003"`. `L057` (`2026-12-18`) says `ST002`'s `"Build the first prototype"` is pending, contradicting `roadmaps.json` (`updated_at: 2026-12-01`, marked `done`).
- **FAQs:** Conflicting duplicates exist—`F017` (`2026-09-01`: 12h notice, 3 reschedules/month) supersedes `F002` (`2025-08-10`); `F018` (`2026-07-15`: pro-rata 14 days) supersedes `F003` (`2025-06-01`). `F020` and `F021` have `audience: "internal"`. `F016` defines the winter break (`2026-12-30` to `2027-01-03`).
- **Cleanup:** Removed a redundant nested `data/data/` copy identical to `data/`.

## Key Decisions & Assumptions

- **Single-place enforcement:** `src/auth.ts` validates `caller_id` + `role` against the store and checks student/session access before any tool runs. Spoofed/mismatched identities return `forbidden`; unauthorized access to existing students/sessions returns `forbidden` (without leaking details); truly unknown IDs and missing roadmaps (`ST015`) return `not_found`.
- **Privacy & prompt injection:** Public projections in `src/store.ts` match `sample_calls.json` and strip `internal_note`, `mentor_id`, `phone`, `email`, `logged_by`, `category`, and `audience` for all callers—so `S010`'s prompt injection and `S012`'s sensitive note are never emitted. Only `coach` sees `audience: "internal"` FAQs.
- **Time & normalization:** Sessions are deduplicated by `session_id` and compared by epoch ms (so `S007` is upcoming and `S006` is past). `DD/MM/YYYY` log dates and lowercase IDs (`st003`) are normalized to ISO / uppercase on load. `ST011`'s name is trimmed and title-cased (`"Aarav Khanna"`).
- **Cancelled sessions:** `list_sessions(status: "upcoming")` excludes `cancelled` (`S009`) so the assistant doesn't report cancelled meetings as scheduled; omitting `status` returns full history including `cancelled`.
- **Stale roadmap vs progress contradiction:** `get_roadmap` preserves the `sample_calls.json` shape (no extra keys); the `GET /tools` description instructs the model to cross-check `get_progress` for recent updates.
- **FAQ search:** Drops superseded duplicates, ranks by stopword-filtered stemmed keyword overlap, and returns `[]` for unrelated or stopword-only queries (never guesses).
- **Action rules:** `reschedule_session` (`src/policy.ts`) enforces active student status, future `scheduled` session, ≥12h notice (`F017`, blocking `S007`), max 3 reschedules/month per student in IST (`F017`), explicit timezone offset, no winter break dates (`F016`, though moving `S068` *out* of break is allowed), and no student/mentor overlaps (without leaking other students). `escalate_to_coach` and `log_feedback` remain allowed for paused students (`ST013`).
- **Persistence & reset:** Successful action calls append JSONL entries to `actions_log.jsonl`. `POST /reset` reloads the clean dataset from `data/`, resets ID counters (`T-0001`, `FB-0001`), and clears `actions_log.jsonl`.

## Layout

`src/types.ts` (types & error envelopes) · `src/store.ts` (normalization, projections, log, reset) · `src/auth.ts` (centralized authz) · `src/policy.ts` (reschedule rules) · `src/tools.ts` (8 handlers) · `src/schemas.ts` (`GET /tools` specs) · `src/app.ts` (Express routes & error mapping) · `src/index.ts` (server entrypoint).
