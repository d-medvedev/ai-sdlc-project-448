#!/usr/bin/env node
// Project-side verifier for the SDLC planning-manifest binding.
//
// V1.1 `specHash` can only bind one `specRef` file. This project points
// `specRef` at docs/planning/<runId>/approval-manifest.json, which records the
// sha256 of every normative OpenSpec planning artifact (proposal, design,
// tasks and all delta specs). The deterministic SDLC tool hashes the manifest
// file; this script re-hashes the artifacts the manifest names, so a change to
// any planning artifact after approval is detectable without changing the
// orchestrator core.
//
// Usage:
//   node scripts/sdlc-planning-manifest.mjs write [change]
//   node scripts/sdlc-planning-manifest.mjs verify [--state-dir DIR] [--manifest PATH] [--change NAME]
//
// Exit codes: 0 ok, 1 verification/usage failure.

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REQUIRED_FILES = ["proposal.md", "design.md", "tasks.md"];
const MANIFEST_SCHEMA_VERSION = 1;
const ALGORITHM = "sha256";

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function sha256Text(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function toPosix(path) {
  return path.split(sep).join("/");
}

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

function gitOutput(cwd, args) {
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function stateCandidates() {
  const candidates = [];
  const env = process.env.SDLC_STATE_DIR;
  if (env) candidates.push(resolve(env));
  candidates.push(join(REPO_ROOT, ".sdlc"));

  const commonDir = gitOutput(REPO_ROOT, ["rev-parse", "--git-common-dir"]);
  if (commonDir) {
    const absCommon = resolve(REPO_ROOT, commonDir);
    candidates.push(join(dirname(absCommon), ".sdlc"));
  }

  const worktrees = gitOutput(REPO_ROOT, ["worktree", "list", "--porcelain"]);
  if (worktrees) {
    for (const line of worktrees.split("\n")) {
      if (line.startsWith("worktree ")) {
        candidates.push(join(resolve(line.slice("worktree ".length)), ".sdlc"));
      }
    }
  }
  return [...new Set(candidates)];
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function findState() {
  let fallback = null;
  for (const stateDir of stateCandidates()) {
    const path = join(stateDir, "state.json");
    if (!existsSync(path)) continue;
    const state = readJson(path);
    if (!state) continue;
    if (!fallback) fallback = { stateDir, state };
    if (state.worktree && existsSync(state.worktree)) {
      try {
        if (realpathSync(state.worktree) === realpathSync(REPO_ROOT)) {
          return { stateDir, state };
        }
      } catch {
        // Ignore an unreadable candidate and keep looking.
      }
    }
  }
  return fallback;
}

function listActiveChanges() {
  const changesDir = join(REPO_ROOT, "openspec", "changes");
  if (!existsSync(changesDir)) return [];
  return readdirSync(changesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "archive")
    .map((entry) => entry.name);
}

function listArchiveDirs(change) {
  const archiveDir = join(REPO_ROOT, "openspec", "changes", "archive");
  if (!existsSync(archiveDir)) return [];
  return readdirSync(archiveDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => name === change || name.endsWith(`-${change}`))
    .map((name) => join(archiveDir, name));
}

function walkMarkdown(dir) {
  const result = [];
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && entry.name.endsWith(".md")) result.push(full);
    }
  };
  if (existsSync(dir)) visit(dir);
  return result;
}

function normativeFiles(changeRoot) {
  const files = [];
  for (const name of REQUIRED_FILES) {
    const path = join(changeRoot, name);
    if (existsSync(path) && statSync(path).isFile()) files.push(path);
  }
  files.push(...walkMarkdown(join(changeRoot, "specs")));
  return files;
}

function aggregatePayload(manifest) {
  return JSON.stringify({
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    change: manifest.change,
    algorithm: ALGORITHM,
    artifacts: manifest.artifacts,
  });
}

function resolveChange(args, state) {
  const requested = args.flags.change || args.positional[0];
  if (requested) return requested;
  if (state && state.runId) return state.runId;
  const active = listActiveChanges();
  if (active.length === 1) return active[0];
  fail(
    active.length === 0
      ? "no active OpenSpec change; pass the change name explicitly"
      : `ambiguous change; active changes: ${active.join(", ")}`,
  );
  return null;
}

function writeManifest(args) {
  const stateInfo = findState();
  const state = stateInfo ? stateInfo.state : null;
  const change = resolveChange(args, state);
  const changeRoot = join(REPO_ROOT, "openspec", "changes", change);
  if (!existsSync(changeRoot)) fail(`change directory not found: openspec/changes/${change}`);

  const files = normativeFiles(changeRoot);
  const present = new Set(files.map((path) => toPosix(relative(changeRoot, path))));
  const missing = REQUIRED_FILES.filter((name) => !present.has(name));
  if (missing.length > 0) fail(`missing required planning artifacts: ${missing.join(", ")}`);
  const specFiles = files.filter((path) => {
    const rel = toPosix(relative(changeRoot, path));
    return rel.startsWith("specs/");
  });
  if (specFiles.length === 0) fail("no delta spec files under specs/");

  const artifacts = files
    .map((path) => ({
      path: `openspec/changes/${change}/${toPosix(relative(changeRoot, path))}`,
      sha256: sha256File(path),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    change,
    algorithm: ALGORITHM,
    generatedAt: new Date().toISOString(),
    artifacts,
  };
  manifest.aggregateSha256 = sha256Text(aggregatePayload(manifest));

  const outPath = join(REPO_ROOT, "docs", "planning", change, "approval-manifest.json");
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  console.log(
    JSON.stringify(
      {
        ok: true,
        change,
        manifest: toPosix(relative(REPO_ROOT, outPath)),
        artifacts: artifacts.length,
        aggregateSha256: manifest.aggregateSha256,
      },
      null,
      2,
    ),
  );
}

function loadManifest(args, state) {
  if (args.flags.manifest) {
    const path = resolve(REPO_ROOT, args.flags.manifest);
    if (!existsSync(path)) fail(`manifest not found: ${args.flags.manifest}`);
    return { path, manifest: readJson(path) };
  }
  const specRef = state && state.taskSnapshot ? state.taskSnapshot.specRef : null;
  if (specRef) {
    const path = join(REPO_ROOT, specRef);
    if (!existsSync(path)) fail(`specRef file not found in worktree: ${specRef}`);
    return { path, manifest: readJson(path) };
  }
  const change = args.flags.change || args.positional[0];
  if (!change)
    fail(
      "cannot determine manifest: state has no taskSnapshot.specRef; pass --manifest or --change",
    );
  const path = join(REPO_ROOT, "docs", "planning", change, "approval-manifest.json");
  if (!existsSync(path)) fail(`manifest not found: ${toPosix(relative(REPO_ROOT, path))}`);
  return { path, manifest: readJson(path) };
}

function verifyManifest(args) {
  const stateInfo = findState();
  if (!stateInfo) {
    if (!args.flags.manifest && !args.flags.change && args.positional.length === 0) {
      // The mandatory check also runs on the integration branch and in ordinary
      // CI, where there is no active SDLC run and therefore nothing approved to
      // verify. During /sdlc the state always exists, so this branch cannot hide
      // a real approval mismatch.
      console.log(
        JSON.stringify(
          { ok: true, skipped: true, reason: "no active SDLC run (state not found)" },
          null,
          2,
        ),
      );
      return;
    }
    fail(
      "state not found; pass --state-dir/SDLC_STATE_DIR when verifying an existing run, " +
        "or --manifest/--change for a standalone audit",
    );
  }
  const { state } = stateInfo;
  const { path: manifestPath, manifest } = loadManifest(args, state);
  if (!manifest) fail(`invalid manifest JSON: ${toPosix(relative(REPO_ROOT, manifestPath))}`);
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION)
    fail("unsupported manifest schemaVersion");
  if (!manifest.change || typeof manifest.change !== "string") fail("manifest.change is required");
  if (!Array.isArray(manifest.artifacts)) fail("manifest.artifacts must be an array");
  if (state && state.runId !== manifest.change) {
    fail(
      `runId/change mismatch: state.runId=${state.runId} manifest.change=${manifest.change}; ` +
        "acceptance.dotIgnorePaths uses <runId>, so they must be identical",
    );
  }

  const prefix = `openspec/changes/${manifest.change}/`;
  const errors = [];
  const seen = new Set();
  const relPaths = new Set();
  for (const artifact of manifest.artifacts) {
    if (!artifact || typeof artifact.path !== "string" || typeof artifact.sha256 !== "string") {
      errors.push("artifact entry requires path and sha256");
      continue;
    }
    if (!artifact.path.startsWith(prefix)) {
      errors.push(`artifact outside ${prefix}: ${artifact.path}`);
      continue;
    }
    if (seen.has(artifact.path)) {
      errors.push(`duplicate artifact: ${artifact.path}`);
      continue;
    }
    seen.add(artifact.path);
    const rel = artifact.path.slice(prefix.length);
    relPaths.add(rel);

    const activePath = join(REPO_ROOT, artifact.path);
    if (existsSync(activePath)) {
      const actual = sha256File(activePath);
      if (actual !== artifact.sha256) errors.push(`hash mismatch: ${artifact.path}`);
      continue;
    }

    const archives = listArchiveDirs(manifest.change).filter((dir) => existsSync(join(dir, rel)));
    if (archives.length === 0) {
      errors.push(`artifact not found in active change or archive: ${artifact.path}`);
    } else if (archives.length > 1) {
      errors.push(`ambiguous archive candidate for ${artifact.path}`);
    } else {
      const actual = sha256File(join(archives[0], rel));
      if (actual !== artifact.sha256) {
        errors.push(
          `archived hash mismatch: ${toPosix(relative(REPO_ROOT, join(archives[0], rel)))}`,
        );
      }
    }
  }

  const activeRoot = join(REPO_ROOT, "openspec", "changes", manifest.change);
  const archives = listArchiveDirs(manifest.change).filter((dir) => existsSync(dir));
  const currentRoot = existsSync(activeRoot)
    ? activeRoot
    : archives.length === 1
      ? archives[0]
      : null;
  if (!currentRoot) {
    errors.push(`change ${manifest.change} is neither active nor a unique archive directory`);
  } else {
    const actualFiles = new Set(
      normativeFiles(currentRoot).map((file) => toPosix(relative(currentRoot, file))),
    );
    for (const rel of actualFiles) {
      if (!relPaths.has(rel)) errors.push(`unapproved planning artifact: ${rel}`);
    }
    for (const rel of relPaths) {
      if (!actualFiles.has(rel)) errors.push(`manifest artifact missing on disk: ${rel}`);
    }
  }

  if (typeof manifest.aggregateSha256 !== "string") {
    errors.push("manifest.aggregateSha256 is required");
  } else {
    const aggregate = sha256Text(aggregatePayload(manifest));
    if (aggregate !== manifest.aggregateSha256) errors.push("aggregateSha256 mismatch");
  }

  if (errors.length > 0) fail(errors);
  console.log(
    JSON.stringify(
      {
        ok: true,
        change: manifest.change,
        runId: state ? state.runId : null,
        manifest: toPosix(relative(REPO_ROOT, manifestPath)),
        artifacts: manifest.artifacts.length,
        source: existsSync(activeRoot) ? "active" : "archive",
        aggregateSha256: manifest.aggregateSha256,
      },
      null,
      2,
    ),
  );
}

const args = parseArgs(process.argv.slice(2));
if (args.command === "write") writeManifest(args);
else if (args.command === "verify") verifyManifest(args);
else {
  console.error(
    "usage: node scripts/sdlc-planning-manifest.mjs write [change] | verify [--state-dir DIR] [--manifest PATH]",
  );
  process.exit(1);
}
