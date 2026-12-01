import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildManifest,
  findState,
  normalizeTasksContent,
  planningManifestPath,
  reviewReportPath,
  sha256Text,
  verifyBaseSpecsForRoot,
  verifyManifestForRoot,
} from "./sdlc-integration-lib.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
delete process.env.SDLC_STATE_DIR;
const TASKS = "- [ ] first task\n- [ ] second task\n";
const PROPOSAL = "# Proposal\n\nDemo.\n";
const DESIGN = "# Design\n\nDemo design.\n";
const SPEC = "# Demo\n\n## ADDED Requirements\n\n### Requirement: R1\n\nSHALL work.\n";

function tempRoot(prefix = "sdlc-integration-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

function write(root, rel, content) {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
  return path;
}

function writeJson(root, rel, value) {
  return write(root, rel, `${JSON.stringify(value, null, 2)}\n`);
}

function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initRepo(root) {
  git(root, "init", "-q");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
}

function commit(root, message = "commit") {
  git(root, "add", "-A");
  git(root, "commit", "-qm", message);
  return git(root, "rev-parse", "HEAD");
}

function seedChange(root, change) {
  write(root, `openspec/changes/${change}/proposal.md`, PROPOSAL);
  write(root, `openspec/changes/${change}/design.md`, DESIGN);
  write(root, `openspec/changes/${change}/tasks.md`, TASKS);
  write(root, `openspec/changes/${change}/specs/demo/spec.md`, SPEC);
}

function seedState(root, change, extra = {}) {
  writeJson(root, ".sdlc/state.json", {
    runId: change,
    worktree: root,
    taskSnapshot: { specRef: planningManifestPath(change) },
    approvals: [],
    ...extra,
  });
}

function createManifest(root, change) {
  const result = buildManifest(root, change);
  mkdirSync(dirname(result.outPath), { recursive: true });
  writeFileSync(result.outPath, `${JSON.stringify(result.manifest, null, 2)}\n`, "utf8");
  return result.manifest;
}

function installScripts(root) {
  for (const name of [
    "sdlc-integration-lib.mjs",
    "sdlc-planning-manifest.mjs",
    "sdlc-verify-base-specs.mjs",
  ]) {
    write(root, `scripts/${name}`, readFileSync(join(REPO_ROOT, "scripts", name), "utf8"));
  }
}

function baseSpec(requirements) {
  return `# Demo Specification\n\n## Purpose\n\nDemo purpose.\n\n## Requirements\n\n${requirements.join("\n\n")}\n`;
}

const R1_OLD = `### Requirement: R1\n\nOld R1 text.\n\n#### Scenario: S1\n\n- **WHEN** a\n- **THEN** b`;
const R1_NEW = `### Requirement: R1\n\nNew R1 text.\n\n#### Scenario: S1\n\n- **WHEN** a\n- **THEN** b`;
const R2 = `### Requirement: R2\n\nKeep R2 text.\n\n#### Scenario: S2\n\n- **WHEN** c\n- **THEN** d`;
const R3 = `### Requirement: R3\n\nRemove me.\n\n#### Scenario: S3\n\n- **WHEN** e\n- **THEN** f`;
const R4 = `### Requirement: R4\n\nNew R4 text.\n\n#### Scenario: S4\n\n- **WHEN** g\n- **THEN** h`;

function deltaSpec() {
  return `# Spec Delta\n\n## Purpose\n\nDemo purpose.\n\n## MODIFIED Requirements\n\n${R1_NEW}\n\n## ADDED Requirements\n\n${R4}\n\n## REMOVED Requirements\n\n### Requirement: R3\n`;
}

function setupBaseFixture({ finalRequirements = [R1_NEW, R2, R4], extraFiles = [] } = {}) {
  const root = tempRoot("sdlc-base-");
  initRepo(root);
  write(root, "openspec/specs/demo/spec.md", baseSpec([R1_OLD, R2, R3]));
  const accepted = commit(root, "accepted");
  write(root, "openspec/changes/archive/2026-12-01-demo/specs/demo/spec.md", deltaSpec());
  write(root, "openspec/specs/demo/spec.md", baseSpec(finalRequirements));
  for (const [rel, content] of extraFiles) write(root, rel, content);
  commit(root, "archive");
  seedState(root, "demo", {
    approvals: [
      {
        scope: "acceptance",
        decision: "approved",
        acceptedCommitSha: accepted,
      },
    ],
  });
  return { root, accepted };
}

test("manifest: task checkbox toggles do not change the hash", () => {
  const normalizedOpen = normalizeTasksContent(TASKS);
  const normalizedDone = normalizeTasksContent("- [x] first task\n- [X] second task\n");
  assert.equal(sha256Text(normalizedOpen), sha256Text(normalizedDone));
});

test("manifest: task text, order and composition remain significant", () => {
  const base = normalizeTasksContent(TASKS);
  assert.notEqual(base, normalizeTasksContent("- [ ] first task changed\n- [ ] second task\n"));
  assert.notEqual(base, normalizeTasksContent("- [ ] second task\n- [ ] first task\n"));
  assert.notEqual(base, normalizeTasksContent("- [ ] first task\n"));
});

test("manifest: checkbox change passes, text change and file add/remove fail", () => {
  const root = tempRoot();
  try {
    seedChange(root, "demo-change");
    createManifest(root, "demo-change");
    seedState(root, "demo-change");

    let result = verifyManifestForRoot(root);
    assert.equal(result.ok, true, result.errors?.join("\n"));

    write(root, "openspec/changes/demo-change/tasks.md", "- [x] first task\n- [X] second task\n");
    result = verifyManifestForRoot(root);
    assert.equal(result.ok, true, result.errors?.join("\n"));

    write(
      root,
      "openspec/changes/demo-change/tasks.md",
      "- [x] first task changed\n- [X] second task\n",
    );
    result = verifyManifestForRoot(root);
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /hash mismatch: .*tasks\.md/);

    write(root, "openspec/changes/demo-change/tasks.md", TASKS);
    write(root, "openspec/changes/demo-change/specs/extra/spec.md", "# Extra\n");
    result = verifyManifestForRoot(root);
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /unapproved planning artifact: specs\/extra\/spec\.md/);

    rmSync(join(root, "openspec/changes/demo-change/specs/extra"), {
      recursive: true,
    });
    rmSync(join(root, "openspec/changes/demo-change/proposal.md"));
    result = verifyManifestForRoot(root);
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /manifest artifact missing on disk: proposal\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("manifest: standard archive move keeps the manifest valid", () => {
  const root = tempRoot();
  try {
    seedChange(root, "demo-change");
    createManifest(root, "demo-change");
    seedState(root, "demo-change");
    const active = join(root, "openspec/changes/demo-change");
    const archive = join(root, "openspec/changes/archive/2026-12-02-demo-change");
    mkdirSync(dirname(archive), { recursive: true });
    renameSync(active, archive);

    const result = verifyManifestForRoot(root);
    assert.equal(result.ok, true, result.errors?.join("\n"));
    assert.equal(result.source, "archive");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("manifest: active change without state is an error, not a skip", () => {
  const root = tempRoot();
  try {
    seedChange(root, "demo-change");
    createManifest(root, "demo-change");
    const result = verifyManifestForRoot(root);
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /no state for this worktree/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI: manifest check exits non-zero when active change has no state", () => {
  const root = tempRoot();
  try {
    seedChange(root, "demo-change");
    createManifest(root, "demo-change");
    installScripts(root);
    const result = spawnSync("node", ["scripts/sdlc-planning-manifest.mjs", "verify"], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /no state for this worktree/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("manifest: state from another worktree is never used", () => {
  const root = tempRoot();
  try {
    seedChange(root, "demo-change");
    createManifest(root, "demo-change");
    writeJson(root, ".sdlc/state.json", {
      runId: "other-run",
      worktree: "/tmp/another-worktree",
      taskSnapshot: { specRef: planningManifestPath("other-run") },
      approvals: [],
    });
    const result = verifyManifestForRoot(root);
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /foreign states are not used/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("manifest: runId mismatch is an error", () => {
  const root = tempRoot();
  try {
    seedChange(root, "demo-change");
    createManifest(root, "demo-change");
    writeJson(root, ".sdlc/state.json", {
      runId: "other-run",
      worktree: root,
      taskSnapshot: { specRef: planningManifestPath("demo-change") },
      approvals: [],
    });
    const result = verifyManifestForRoot(root);
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /runId\/change mismatch/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("manifest: state is discovered from a linked worktree", () => {
  const base = tempRoot("sdlc-worktree-");
  const main = join(base, "main");
  const linked = join(base, "linked");
  try {
    mkdirSync(main, { recursive: true });
    initRepo(main);
    seedChange(main, "demo-change");
    createManifest(main, "demo-change");
    commit(main, "seed");
    git(main, "worktree", "add", "-q", "-b", "feature", linked);
    writeJson(main, ".sdlc/state.json", {
      runId: "demo-change",
      worktree: linked,
      taskSnapshot: { specRef: planningManifestPath("demo-change") },
      approvals: [],
    });

    const stateInfo = findState(linked);
    assert.equal(stateInfo.exact.length, 1);
    assert.equal(stateInfo.exact[0].state.runId, "demo-change");
    const result = verifyManifestForRoot(linked);
    assert.equal(result.ok, true, result.errors?.join("\n"));
  } finally {
    try {
      git(main, "worktree", "remove", "--force", linked);
    } catch {
      // The directory may already be gone.
    }
    rmSync(base, { recursive: true, force: true });
  }
});

test("reports: spec and code attempts use distinct paths", () => {
  assert.equal(reviewReportPath("demo", "spec", 1), "docs/reviews/demo/spec-attempt-1.md");
  assert.equal(reviewReportPath("demo", "code", 1), "docs/reviews/demo/code-attempt-1.md");
  assert.notEqual(reviewReportPath("demo", "spec", 1), reviewReportPath("demo", "code", 1));
  assert.throws(() => reviewReportPath("demo", "other", 1));
});

test("reports: project instructions do not use the ambiguous attempt path", () => {
  const files = [
    "AGENTS.md",
    "docs/sdlc-integration.md",
    "docs/prompts/review-spec.md",
    "docs/prompts/review-code.md",
    ".opencode/agents/change-reviewer.md",
  ];
  const text = files.map((rel) => readFileSync(join(REPO_ROOT, rel), "utf8")).join("\n");
  assert.match(text, /spec-attempt-<N>\.md/);
  assert.match(text, /code-attempt-<N>\.md/);
  assert.doesNotMatch(text, /docs\/reviews\/<runId>\/attempt-<N>\.md/);
});

test("boundaries: spec review sees a proposal, approval happens later", () => {
  const review = readFileSync(join(REPO_ROOT, "docs/prompts/review-spec.md"), "utf8");
  assert.match(review, /только предложены/);
  assert.doesNotMatch(review, /границы тестирования уже согласованы/);
  const doc = readFileSync(join(REPO_ROOT, "docs/sdlc-integration.md"), "utf8");
  assert.match(doc, /spec-ревью проверяет предложение/);
  assert.match(doc, /человек согласует границы на гейте `approval`/);
});

test("opencode: /sdlc is a markdown command, not a duplicate JSON command", () => {
  const config = readFileSync(join(REPO_ROOT, "opencode.jsonc"), "utf8");
  assert.doesNotMatch(config, /"commands"\s*:/);
  assert.equal(existsSync(join(REPO_ROOT, ".opencode/commands/sdlc.md")), true);
});

test("base specs: archived delta matches final specs", () => {
  const { root } = setupBaseFixture();
  try {
    const result = verifyBaseSpecsForRoot(root);
    assert.equal(result.ok, true, result.errors?.join("\n"));
    assert.equal(result.source, "archive");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("base specs: new capability matches delta purpose and added requirements", () => {
  const root = tempRoot("sdlc-newcap-");
  try {
    initRepo(root);
    write(root, "README.md", "# repo\n");
    const accepted = commit(root, "accepted");
    write(
      root,
      "openspec/changes/archive/2026-12-02-newcap/specs/newcap/spec.md",
      "# Spec Delta\n\n## Purpose\n\nNew capability purpose.\n\n## ADDED Requirements\n\n### Requirement: NEW-1\n\nSHALL work.\n\n#### Scenario: S1\n\n- **WHEN** x\n- **THEN** y\n",
    );
    write(
      root,
      "openspec/specs/newcap/spec.md",
      "# Newcap Specification\n\n## Purpose\n\nNew capability purpose.\n\n## Requirements\n\n### Requirement: NEW-1\n\nSHALL work.\n\n#### Scenario: S1\n\n- **WHEN** x\n- **THEN** y\n",
    );
    commit(root, "archive");
    seedState(root, "newcap", {
      approvals: [
        {
          scope: "acceptance",
          decision: "approved",
          acceptedCommitSha: accepted,
        },
      ],
    });
    const result = verifyBaseSpecsForRoot(root);
    assert.equal(result.ok, true, result.errors?.join("\n"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("base specs: change without a delta leaves base specs unchanged", () => {
  const root = tempRoot("sdlc-nodelta-");
  try {
    initRepo(root);
    write(root, "openspec/specs/demo/spec.md", baseSpec([R1_OLD]));
    const accepted = commit(root, "accepted");
    write(root, "openspec/changes/archive/2026-12-02-docs-only/proposal.md", "# Proposal\n");
    commit(root, "archive docs-only");
    seedState(root, "docs-only", {
      approvals: [
        {
          scope: "acceptance",
          decision: "approved",
          acceptedCommitSha: accepted,
        },
      ],
    });
    const result = verifyBaseSpecsForRoot(root);
    assert.equal(result.ok, true, result.errors?.join("\n"));
    assert.equal(result.capabilities, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("base specs: untouched requirement changes are detected", () => {
  const { root } = setupBaseFixture({
    finalRequirements: [R1_NEW, `${R2}\nExtra sentence.`, R4],
  });
  try {
    const result = verifyBaseSpecsForRoot(root);
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /untouched requirement changed R2/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("base specs: unexpected requirement changes are detected", () => {
  const { root } = setupBaseFixture({
    finalRequirements: [
      R1_NEW,
      R2,
      R4,
      "### Requirement: R5\n\nNot in the delta.\n\n#### Scenario: S5\n\n- **WHEN** x\n- **THEN** y",
    ],
  });
  try {
    const result = verifyBaseSpecsForRoot(root);
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /unexpected requirement in base spec R5/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("base specs: changes outside the accepted delta are detected", () => {
  const { root } = setupBaseFixture({
    extraFiles: [
      [
        "openspec/specs/other/spec.md",
        "# Other Specification\n\n## Purpose\n\nOther.\n\n## Requirements\n",
      ],
    ],
  });
  try {
    const result = verifyBaseSpecsForRoot(root);
    assert.equal(result.ok, false);
    assert.match(
      result.errors.join("\n"),
      /unexpected base spec change outside accepted delta: openspec\/specs\/other\/spec\.md/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("base specs: base specs must not change before archive", () => {
  const root = tempRoot("sdlc-active-");
  try {
    initRepo(root);
    write(root, "openspec/specs/demo/spec.md", baseSpec([R1_OLD]));
    const accepted = commit(root, "accepted");
    write(root, "openspec/changes/demo/specs/demo/spec.md", deltaSpec());
    write(
      root,
      "openspec/specs/demo/spec.md",
      baseSpec([
        R1_OLD,
        "### Requirement: R9\n\nEarly.\n\n#### Scenario: S9\n\n- **WHEN** x\n- **THEN** y",
      ]),
    );
    commit(root, "premature base change");
    seedState(root, "demo", {
      approvals: [
        {
          scope: "acceptance",
          decision: "approved",
          acceptedCommitSha: accepted,
        },
      ],
    });
    const result = verifyBaseSpecsForRoot(root);
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /base specs changed before archive/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("base specs: no acceptance means the check is skipped", () => {
  const root = tempRoot("sdlc-noaccept-");
  try {
    seedChange(root, "demo");
    seedState(root, "demo");
    const result = verifyBaseSpecsForRoot(root);
    assert.equal(result.ok, true);
    assert.equal(result.skipped, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
