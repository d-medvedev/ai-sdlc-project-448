# SDLC V1.1 deterministic tools (State & Events, Limits, Findings & Evidence, Publisher & Gates, Metrics, Audit & Telemetry)

This directory is the deterministic CLI behind `.opencode/skills/sdlc-workflow/SKILL.md`.
The SKILL owns workflow policy; `.sdlc/config.json` owns parameters; `sdlclib` owns
state/event schemas, hashing, locking, publication format and evidence checks. The
orchestrator never edits state/events or publishes GitHub manually — it calls these
commands.

## Commands

```bash
.opencode/sdlc/sdlc state init --snapshot snapshot.json --git git.json \
  --checks-manifest manifest.json --launch-evidence launch.json
.opencode/sdlc/sdlc state read --summary --json
.opencode/sdlc/sdlc state validate [--repair-safe] --json
.opencode/sdlc/sdlc state apply --op op.json --expected-revision N \
  --idempotency-key run:step:N --json
.opencode/sdlc/sdlc review authorize --kind spec|code --json
.opencode/sdlc/sdlc findings import --report <project-report> --kind spec|code \
  --attempt N --write --json
.opencode/sdlc/sdlc findings decide --id finding-1 --decision fixed|rejected|accepted-risk \
  --fix-sha <sha|-> --rationale "<text|->" [--waiver-approval <approvalId>] \
  --decided-by human --json
.opencode/sdlc/sdlc evidence validate --for <stage> [--write] [--bundle <path>] --json
.opencode/sdlc/sdlc gate ask --kind visibility|question|approval|acceptance|findings-decision|limit-exhausted|merge|verification \
  --file question.json [--publish always|never] --json
.opencode/sdlc/sdlc gate answer --question-id q1 --decision approved|rejected \
  --option <option-id> --evidence answer.json [--write-approval <scope>] --json
.opencode/sdlc/sdlc publish sync --json
.opencode/sdlc/sdlc metrics collect [--usage usage.json] [--write|--check] --json
.opencode/sdlc/sdlc audit bundle [--out <path>] --json
.opencode/sdlc/sdlc telemetry emit --kind span|usage|error --payload payload.json --json
.opencode/sdlc/sdlc version
```

## What the tools guarantee

- `state v2` / `events v1.1`: tool-owned fields, typed ops (`set_stage`,
  `record_session`, `record_check`, `set_finalize`, `set_pr`), global append-only
  journal, monotonic `revision`, event/idempotency keys.
- Atomic state writes with outbox journal, `fsync`, `os.replace` and `flock`;
  separate `state.lock` and `publisher.lock`; `state validate --repair-safe` only
  repairs an outbox entry.
- Hashes and snapshots are computed by the tool (`snapshotHash`, spec/boundaries,
  report hashes); state never trusts a manually supplied hash.
- Review limits are authorized before delegation; `record_session` review requires
  an unconsumed matching authorization; counters never reset.
- Findings are machine-readable, require human decisions and closure/waiver;
  `limit-exhausted` waivers use one `approvalId` across gates, findings and
  evidence and are bound to current counters and snapshot.
- Gates persist `pendingAction` before publishing; `ask_allowed=false` is
  authoritative; repeated asks check the question identity and unfinished
  publication; answers are strictly bound to kind/scope/decision/option/evidence.
- Publisher uses a separate lock, allowlist/redaction, marker + actual-content
  read-back, corrections instead of history rewrites, and an idempotency key that
  includes body and the published checkpoint set (new comments are not lost when
  the body is unchanged).
- Manual verification is one human event format shared by gates, metrics and
  evidence; a rejected verification never satisfies the final gate.
- `evidence validate` checks schema, hashes, reviews/reports, findings closure,
  checks coverage at HEAD, limits, approvals/bindings, git, publication and
  read-only GitHub merge evidence; guarded `set_stage` revalidates prospectively.
- `metrics collect` is computed from events with `throughSeq`/prefix hash and an
  explicit `automatedOps/(automatedOps+manualOps)` denominator.
- `audit bundle` is a read-only final snapshot outside state/events. It records
  state/event file hashes and immutable copies (`state.snapshot`/`events.snapshot`),
  approvals, findings, checks, publication, metrics, artifact refs and the original
  review reports with their hashes, so evidence remains checkable after the
  worktree is removed and after a later run replaces `.sdlc/state.json`
  (`historical:true`). `payloadSha256` excludes itself; no hash cycle or
  state/event back-reference is created. `E_BUNDLE_RACE` rejects a bundle if
  state/events change during generation. `--out` cannot overwrite state, events,
  config, source artifacts or another run's bundle and is symlink/hardlink-safe
  (`E_BUNDLE_OUT_PROTECTED`).
- `evidence validate` adds `TEL-01` (telemetry spool allowlist/secret warning) and
  `BUNDLE-01` (warning until `done`, blocking with `--bundle`; `MET-01` is also
  blocking in `--bundle` mode).
- `telemetry emit` is opt-in (`telemetry.enabled=false` by default), uses
  `NullSink` or a local NDJSON spool, keeps only `runId/stage/role/sessionId/
  model/provider/tokens/cost/latencyMs/eventId`, deduplicates by `eventId`, and
  never blocks the workflow: telemetry failures are reported, not raised.
  Concurrent spool writes are not serialized — a documented limitation: the
  spool is auxiliary telemetry, not workflow evidence.

Phase 6 (audit bundle, telemetry) and Phase 7 (tool-only scenario/E2E) are
implemented; Langfuse and the OpenCode DB
usage adapter remain out of scope. `BUNDLE-01`/`TEL-01` are now implemented;
`BUNDLE-01` remains warning-only unless `--bundle` is passed.

## Tests

```bash
python3 -m unittest discover -s .opencode/sdlc/tests -t .opencode/sdlc -v
```
