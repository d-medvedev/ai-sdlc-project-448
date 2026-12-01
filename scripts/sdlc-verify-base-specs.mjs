#!/usr/bin/env node
// Project-side finalization check: the base specs merged by openspec archive
// must match the accepted delta exactly and must not contain unrelated edits.
//
// openspec/specs/** is excluded from acceptance invalidation because a normal
// archive changes it. This check narrows that exclusion: it compares the
// accepted base specs, the archived delta and the final base specs requirement
// by requirement.
//
// Usage: node scripts/sdlc-verify-base-specs.mjs verify [--state-dir DIR]
// Exit codes: 0 ok/skipped, 1 verification/usage failure.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyBaseSpecsForRoot } from "./sdlc-integration-lib.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function fail(errors) {
  const list = Array.isArray(errors) ? errors : [errors];
  console.log(JSON.stringify({ ok: false, errors: list }, null, 2));
  process.exit(1);
}

function parseArgs(argv) {
  const args = { command: argv[0], flags: {} };
  for (let i = 1; i < argv.length; i += 1) {
    const item = argv[i];
    if (item.startsWith("--")) {
      const key = item.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        args.flags[key] = next;
        i += 1;
      } else {
        args.flags[key] = true;
      }
    }
  }
  return args;
}

function verify() {
  const result = verifyBaseSpecsForRoot(REPO_ROOT);
  if (!result.ok) fail(result.errors);
  console.log(JSON.stringify(result, null, 2));
}

const args = parseArgs(process.argv.slice(2));
if (args.flags["state-dir"] === true) fail("--state-dir requires a directory");
if (args.flags["state-dir"]) {
  process.env.SDLC_STATE_DIR = resolve(REPO_ROOT, args.flags["state-dir"]);
}
if (args.command === "verify") verify();
else {
  console.error("usage: node scripts/sdlc-verify-base-specs.mjs verify [--state-dir DIR]");
  process.exit(1);
}
