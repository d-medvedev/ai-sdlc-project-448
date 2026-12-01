#!/usr/bin/env node
// Project-side verifier for the SDLC planning-manifest binding.
//
// V1.1 `specHash` can only bind one `specRef` file. This project points
// `specRef` at docs/planning/<runId>/approval-manifest.json, which records the
// sha256 of every normative OpenSpec planning artifact (proposal, design,
// tasks and all delta specs). tasks.md is hashed after normalizing only task
// completion checkboxes, because openspec-apply-change toggles them.
//
// Usage:
//   node scripts/sdlc-planning-manifest.mjs write [change]
//   node scripts/sdlc-planning-manifest.mjs verify [--state-dir DIR] [--manifest PATH] [--change NAME]
//
// Exit codes: 0 ok/skipped outside an active run, 1 verification/usage failure.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildManifest,
  findState,
  listActiveChanges,
  planningManifestPath,
  toPosix,
  verifyManifestForRoot,
} from "./sdlc-integration-lib.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function fail(errors) {
  const list = Array.isArray(errors) ? errors : [errors];
  console.log(JSON.stringify({ ok: false, errors: list }, null, 2));
  process.exit(1);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const args = { command, positional: [], flags: {} };
  for (let i = 0; i < rest.length; i += 1) {
    const item = rest[i];
    if (item.startsWith("--")) {
      const key = item.slice(2);
      const next = rest[i + 1];
      if (next && !next.startsWith("--")) {
        args.flags[key] = next;
        i += 1;
      } else {
        args.flags[key] = true;
      }
    } else {
      args.positional.push(item);
    }
  }
  return args;
}

function resolveChange(args, state) {
  const requested = args.flags.change || args.positional[0];
  if (requested) return requested;
  if (state && state.runId) return state.runId;
  const active = listActiveChanges(REPO_ROOT);
  if (active.length === 1) return active[0];
  fail(
    active.length === 0
      ? "no active OpenSpec change; pass the change name explicitly"
      : `ambiguous change; active changes: ${active.join(", ")}`,
  );
  return null;
}

function writeManifest(args) {
  const stateInfo = findState(REPO_ROOT);
  const state = stateInfo.exact.length === 1 ? stateInfo.exact[0].state : null;
  const change = resolveChange(args, state);
  let result;
  try {
    result = buildManifest(REPO_ROOT, change);
  } catch (error) {
    fail(error.message);
  }
  mkdirSync(dirname(result.outPath), { recursive: true });
  writeFileSync(result.outPath, `${JSON.stringify(result.manifest, null, 2)}\n`, "utf8");
  console.log(
    JSON.stringify(
      {
        ok: true,
        change,
        manifest: toPosix(planningManifestPath(change)),
        artifacts: result.manifest.artifacts.length,
        aggregateSha256: result.manifest.aggregateSha256,
        tasksHashNormalized: true,
      },
      null,
      2,
    ),
  );
}

function verifyManifest(args) {
  const result = verifyManifestForRoot(REPO_ROOT, {
    manifest: args.flags.manifest,
    change: args.flags.change,
  });
  if (!result.ok) fail(result.errors);
  if (result.skipped) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(
    JSON.stringify(
      {
        ok: true,
        change: result.change,
        runId: result.runId,
        manifest: result.manifest,
        artifacts: result.artifacts,
        source: result.source,
        aggregateSha256: result.aggregateSha256,
        tasksHashNormalized: true,
      },
      null,
      2,
    ),
  );
}

const args = parseArgs(process.argv.slice(2));
if (args.flags["state-dir"] === true) fail("--state-dir requires a directory");
if (args.flags.manifest === true) fail("--manifest requires a path");
if (args.flags.change === true) fail("--change requires a name");
if (args.flags["state-dir"]) {
  process.env.SDLC_STATE_DIR = resolve(REPO_ROOT, args.flags["state-dir"]);
}
if (args.command === "write") writeManifest(args);
else if (args.command === "verify") verifyManifest(args);
else {
  console.error(
    "usage: node scripts/sdlc-planning-manifest.mjs write [change] | verify [--state-dir DIR] [--manifest PATH]",
  );
  process.exit(1);
}
