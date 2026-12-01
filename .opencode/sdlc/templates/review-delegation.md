# Review delegation template (project-owned prompt may extend this)

Use a new independent session for every review attempt. The reviewer is read-only on product code.

Inputs (explicitly read):
- normalized task snapshot from `state read --summary` / state (never the source task file);
- specification and agreed test boundaries;
- reviewed SHA + diff;
- project review rules (for example `docs/prompts/review-code.md` or `review-spec.md`).

Rules:
- Do not modify product files, do not commit, do not change HEAD.
- Write the report only in the project-defined location (for example `docs/reviews/<runId>/attempt-<N>.md`); no universal report catalog, no `.sdlc` report directory.
- Start the report with the machine-readable block below; `sdlc findings import` rejects a report without it.
- Keep the report free of absolute paths, tokens, secrets and full dialogs.
- After the review, the orchestrator verifies that product paths are clean and HEAD did not move; otherwise the review is invalid and a new session is required.
