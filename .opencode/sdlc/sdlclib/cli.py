import argparse
import json
import os
import sys

from .errors import SdlcError
from .evidence import validate as validate_evidence
from .findings import decide_finding, import_findings
from . import audit as audit_mod
from . import gates
from .jsonio import read_json
from .limits import authorize as authorize_review
from .metrics import collect as collect_metrics
from . import publisher
from .state import apply_op, init_state, read_state, validate_state_file
from . import telemetry as telemetry_mod

TOOL_VERSION = "1.1-phase7"


def _state_dir(args):
    value = args.state_dir or os.environ.get("SDLC_STATE_DIR") or os.path.join(os.getcwd(), ".sdlc")
    return os.path.abspath(value)


def _print(obj, as_json, stream=None):
    stream = stream or sys.stdout
    if as_json:
        print(json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True), file=stream)
    else:
        if isinstance(obj, dict):
            for key in sorted(obj):
                value = obj[key]
                if isinstance(value, (dict, list)):
                    print(f"{key}: {json.dumps(value, ensure_ascii=False)}")
                else:
                    print(f"{key}: {value}")
        else:
            print(obj)


def _load_file(path):
    if not path:
        raise SdlcError("E_ARGUMENT", "file path is required", exit_code=5)
    return read_json(path)


def _build_parser():
    parser = argparse.ArgumentParser(
        prog="sdlc",
        description="SDLC Orchestrator V1.1 deterministic tools (Phase 7 scenario/E2E)",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    def state_dir(ap):
        ap.add_argument("--state-dir", default=None, help="absolute .sdlc directory")

    p = sub.add_parser("state", help="state and events operations")
    state_sub = p.add_subparsers(dest="state_command", required=True)

    p_init = state_sub.add_parser("init", help="create a new state v2")
    state_dir(p_init)
    p_init.add_argument("--snapshot", required=True)
    p_init.add_argument("--git", required=True)
    p_init.add_argument("--checks-manifest", required=True)
    p_init.add_argument("--launch-evidence", required=True)
    p_init.add_argument("--run-id", default=None)
    p_init.add_argument("--archive-current", action="store_true")
    p_init.add_argument("--json", action="store_true")

    p_read = state_sub.add_parser("read", help="read state")
    state_dir(p_read)
    p_read.add_argument("--summary", action="store_true")
    p_read.add_argument("--json", action="store_true")

    p_validate = state_sub.add_parser("validate", help="validate state, events and config")
    state_dir(p_validate)
    p_validate.add_argument("--repair-safe", action="store_true")
    p_validate.add_argument("--json", action="store_true")

    p_apply = state_sub.add_parser("apply", help="apply one typed state op")
    state_dir(p_apply)
    p_apply.add_argument("--op", required=True)
    p_apply.add_argument("--expected-revision", required=True, type=int)
    p_apply.add_argument("--idempotency-key", required=True)
    p_apply.add_argument("--dry-run", action="store_true")
    p_apply.add_argument("--json", action="store_true")

    p_metrics = sub.add_parser("metrics", help="deterministic metrics")
    metrics_sub = p_metrics.add_subparsers(dest="metrics_command", required=True)
    p_collect = metrics_sub.add_parser("collect", help="compute metrics from events")
    state_dir(p_collect)
    p_collect.add_argument("--usage", default=None)
    group = p_collect.add_mutually_exclusive_group()
    group.add_argument("--write", action="store_true")
    group.add_argument("--check", action="store_true")
    p_collect.add_argument("--json", action="store_true")

    p_review = sub.add_parser("review", help="review limits")
    review_sub = p_review.add_subparsers(dest="review_command", required=True)
    p_auth = review_sub.add_parser("authorize", help="authorize a spec/code review attempt")
    state_dir(p_auth)
    p_auth.add_argument("--kind", required=True, choices=["spec", "code"])
    p_auth.add_argument("--json", action="store_true")

    p_findings = sub.add_parser("findings", help="findings import/decide")
    findings_sub = p_findings.add_subparsers(dest="findings_command", required=True)
    p_import = findings_sub.add_parser("import", help="import machine-readable review findings")
    state_dir(p_import)
    p_import.add_argument("--report", required=True)
    p_import.add_argument("--kind", required=True, choices=["spec", "code"])
    p_import.add_argument("--attempt", required=True, type=int)
    p_import.add_argument("--write", action="store_true")
    p_import.add_argument("--json", action="store_true")
    p_decide = findings_sub.add_parser("decide", help="record a human finding decision")
    state_dir(p_decide)
    p_decide.add_argument("--id", required=True)
    p_decide.add_argument("--decision", required=True, choices=["fixed", "rejected", "accepted-risk"])
    p_decide.add_argument("--fix-sha", default=None)
    p_decide.add_argument("--rationale", default=None)
    p_decide.add_argument("--waiver-approval", default=None)
    p_decide.add_argument("--waiver-reason", default=None)
    p_decide.add_argument("--decided-by", default="human")
    p_decide.add_argument("--dry-run", action="store_true")
    p_decide.add_argument("--json", action="store_true")

    p_evidence = sub.add_parser("evidence", help="evidence validation")
    evidence_sub = p_evidence.add_subparsers(dest="evidence_command", required=True)
    p_validate = evidence_sub.add_parser("validate", help="validate evidence")
    state_dir(p_validate)
    p_validate.add_argument("--for", dest="for_stage", default=None)
    p_validate.add_argument("--write", action="store_true")
    p_validate.add_argument("--bundle", default=None)
    p_validate.add_argument("--json", action="store_true")

    p_audit = sub.add_parser("audit", help="final audit bundle")
    audit_sub = p_audit.add_subparsers(dest="audit_command", required=True)
    p_bundle = audit_sub.add_parser("bundle", help="write the final evidence snapshot")
    state_dir(p_bundle)
    p_bundle.add_argument("--out", default=None)
    p_bundle.add_argument("--json", action="store_true")

    p_telemetry = sub.add_parser("telemetry", help="optional technical telemetry")
    telemetry_sub = p_telemetry.add_subparsers(dest="telemetry_command", required=True)
    p_emit = telemetry_sub.add_parser("emit", help="emit one allowlisted telemetry record")
    state_dir(p_emit)
    p_emit.add_argument("--kind", required=True, choices=["span", "usage", "error"])
    p_emit.add_argument("--payload", required=True)
    p_emit.add_argument("--json", action="store_true")

    p_gate = sub.add_parser("gate", help="human gates")
    gate_sub = p_gate.add_subparsers(dest="gate_command", required=True)
    p_ask = gate_sub.add_parser("ask", help="record and publish a blocking question")
    state_dir(p_ask)
    p_ask.add_argument("--kind", required=True)
    p_ask.add_argument("--file", required=True)
    p_ask.add_argument("--publish", choices=["always", "never"], default="always")
    p_ask.add_argument("--question-id", default=None)
    p_ask.add_argument("--json", action="store_true")
    p_answer = gate_sub.add_parser("answer", help="record a human answer")
    state_dir(p_answer)
    p_answer.add_argument("--question-id", required=True)
    p_answer.add_argument("--decision", required=True)
    p_answer.add_argument("--option", required=True)
    p_answer.add_argument("--evidence", required=True)
    p_answer.add_argument("--write-approval", default=None)
    p_answer.add_argument("--json", action="store_true")

    p_publish = sub.add_parser("publish", help="GitHub projection")
    publish_sub = p_publish.add_subparsers(dest="publish_command", required=True)
    p_sync = publish_sub.add_parser("sync", help="publish current projection")
    state_dir(p_sync)
    p_sync.add_argument("--json", action="store_true")

    p_ver = sub.add_parser("version", help="print tool/schema version")
    p_ver.add_argument("--json", action="store_true")
    return parser


def _summary(result):
    state = result.get("state") or {}
    event = result.get("event") or {}
    return {
        "ok": True,
        "runId": state.get("runId"),
        "revision": state.get("revision"),
        "stage": state.get("stage"),
        "status": state.get("status"),
        "eventId": event.get("eventId"),
        "deduplicated": result.get("deduplicated", False),
        "dry_run": result.get("dry_run", False),
    }


def main(argv=None):
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "version":
            result = {
                "toolVersion": TOOL_VERSION,
                "stateSchemaVersion": 2,
                "eventsSchemaVersion": "1.1",
            }
            _print(result, args.json)
            return 0
        state_dir = _state_dir(args)
        if args.command == "metrics":
            result = collect_metrics(
                state_dir,
                usage_path=args.usage,
                write=args.write,
                check=args.check,
            )
            _print(result, args.json)
            return 0
        if args.command == "review":
            result = authorize_review(state_dir, args.kind)
            _print(result, args.json)
            return 0
        if args.command == "findings":
            if args.findings_command == "import":
                result = import_findings(
                    state_dir,
                    args.report,
                    args.kind,
                    args.attempt,
                    write=args.write,
                )
            else:
                result = decide_finding(
                    state_dir,
                    args.id,
                    args.decision,
                    fix_sha=args.fix_sha,
                    rationale=args.rationale,
                    waiver_approval=args.waiver_approval,
                    waiver_reason=args.waiver_reason,
                    decided_by=args.decided_by,
                    write=not args.dry_run,
                )
            _print(result, args.json)
            return 0
        if args.command == "evidence":
            result = validate_evidence(
                state_dir,
                for_stage=args.for_stage,
                write=args.write,
                bundle=args.bundle,
            )
            _print(result, args.json)
            return 0 if result.get("ok") else 2
        if args.command == "audit":
            result = audit_mod.bundle(state_dir, out=args.out)
            _print(result, args.json)
            return 0
        if args.command == "telemetry":
            try:
                payload = _load_file(args.payload)
            except SdlcError:
                payload = None
            result = telemetry_mod.emit(state_dir, args.kind, payload)
            _print(result, args.json)
            return 0
        if args.command == "gate":
            if args.gate_command == "ask":
                result = gates.ask(
                    state_dir,
                    args.kind,
                    _load_file(args.file),
                    publish=args.publish,
                    question_id=args.question_id,
                )
            else:
                result = gates.answer(
                    state_dir,
                    args.question_id,
                    args.decision,
                    args.option,
                    _load_file(args.evidence),
                    write_approval=args.write_approval,
                )
            _print(result, args.json)
            return 0
        if args.command == "publish":
            result = publisher.sync(state_dir)
            _print(result, args.json)
            return 0
        if args.state_command == "init":
            result = init_state(
                state_dir,
                snapshot=_load_file(args.snapshot),
                git=_load_file(args.git),
                manifest=_load_file(args.checks_manifest),
                launch=_load_file(args.launch_evidence),
                run_id=args.run_id,
                archive_current=args.archive_current,
            )
            _print(_summary(result), args.json)
            return 0
        if args.state_command == "read":
            result = read_state(state_dir, summary=args.summary)
            _print(result, args.json)
            return 0
        if args.state_command == "validate":
            result = validate_state_file(state_dir, repair=args.repair_safe)
            _print(result, args.json)
            return 0
        if args.state_command == "apply":
            result = apply_op(
                state_dir,
                op=_load_file(args.op),
                expected_revision=args.expected_revision,
                idempotency_key=args.idempotency_key,
                dry_run=args.dry_run,
            )
            _print(_summary(result), args.json)
            return 0
        raise SdlcError("E_COMMAND", f"unknown command {args.command}", exit_code=5)
    except SdlcError as exc:
        _print(exc.as_dict(), getattr(args, "json", False), stream=sys.stdout if getattr(args, "json", False) else sys.stderr)
        return exc.exit_code
    except Exception as exc:  # fail closed, never leak a traceback as success
        err = SdlcError("E_INTERNAL", str(exc), exit_code=5)
        _print(err.as_dict(), getattr(args, "json", False), stream=sys.stdout if getattr(args, "json", False) else sys.stderr)
        return 5
