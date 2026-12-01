import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export const REQUIRED_PLANNING_FILES = ["proposal.md", "design.md", "tasks.md"];
export const MANIFEST_SCHEMA_VERSION = 1;
export const ALGORITHM = "sha256";
export const TASKS_NORMALIZATION = "checkbox-v1";

const REQUIREMENT_HEADER = /^###\s*Requirement:\s*(.+?)\s*$/i;
const REQUIREMENTS_SECTION = /^##\s+Requirements(?:[ \t]+#+)?\s*$/i;
const DELTA_TITLES = new Set([
  "added requirements",
  "modified requirements",
  "removed requirements",
  "renamed requirements",
]);

export function toPosix(path) {
  return path.split(sep).join("/");
}

export function sha256Text(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// openspec-apply-change toggles task checkboxes while implementing. Those
// completion marks are not part of the approved plan, so tasks.md is hashed
// after normalizing only the checkbox character. Text, order, list markers and
// task composition remain significant.
export function normalizeTasksContent(text) {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  return normalized
    .split("\n")
    .map((line) => line.replace(/^(\s*(?:[-*+]|\d+[.)])\s+\[)[ xX](\])/, "$1 $2"))
    .join("\n");
}

export function hashNormativeFile(path) {
  if (basename(path) === "tasks.md") {
    return sha256Text(normalizeTasksContent(readFileSync(path, "utf8")));
  }
  return sha256File(path);
}

export function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function safeRealpath(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

export function gitOutput(root, args) {
  try {
    return execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function gitShow(root, ref, path) {
  try {
    return execFileSync("git", ["-C", root, "show", `${ref}:${path}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

export function gitDiffNames(root, from, to, pathspec = []) {
  try {
    const output = execFileSync(
      "git",
      ["-C", root, "diff", "--name-only", from, to, "--", ...pathspec],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return output.split("\n").filter(Boolean);
  } catch {
    return null;
  }
}

export function planningManifestPath(change) {
  return `docs/planning/${change}/approval-manifest.json`;
}

export function reviewReportPath(runId, kind, attempt) {
  if (!["spec", "code"].includes(kind)) {
    throw new Error(`review kind must be spec or code: ${kind}`);
  }
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new Error(`review attempt must be a positive integer: ${attempt}`);
  }
  return `docs/reviews/${runId}/${kind}-attempt-${attempt}.md`;
}

export function listActiveChanges(root) {
  const changesDir = join(root, "openspec", "changes");
  if (!existsSync(changesDir)) return [];
  return readdirSync(changesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "archive")
    .map((entry) => entry.name);
}

export function listArchiveDirs(root, change) {
  const archiveDir = join(root, "openspec", "changes", "archive");
  if (!existsSync(archiveDir)) return [];
  return readdirSync(archiveDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => name === change || name.endsWith(`-${change}`))
    .map((name) => join(archiveDir, name));
}

export function findChangeDir(root, change) {
  const active = join(root, "openspec", "changes", change);
  if (existsSync(active) && statSync(active).isDirectory()) {
    return { root: active, source: "active", archives: [] };
  }
  const archives = listArchiveDirs(root, change).filter(
    (dir) => existsSync(dir) && statSync(dir).isDirectory(),
  );
  if (archives.length === 1) {
    return { root: archives[0], source: "archive", archives };
  }
  return {
    root: null,
    source: archives.length > 1 ? "ambiguous" : null,
    archives,
  };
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

export function normativeFiles(changeRoot) {
  const files = [];
  for (const name of REQUIRED_PLANNING_FILES) {
    const path = join(changeRoot, name);
    if (existsSync(path) && statSync(path).isFile()) files.push(path);
  }
  files.push(...walkMarkdown(join(changeRoot, "specs")));
  return files;
}

export function stateCandidates(root) {
  const candidates = [];
  const env = process.env.SDLC_STATE_DIR;
  if (env) candidates.push(resolve(env));
  candidates.push(join(root, ".sdlc"));

  const commonDir = gitOutput(root, ["rev-parse", "--git-common-dir"]);
  if (commonDir) {
    const absCommon = resolve(root, commonDir);
    candidates.push(join(dirname(absCommon), ".sdlc"));
  }

  const worktrees = gitOutput(root, ["worktree", "list", "--porcelain"]);
  if (worktrees) {
    for (const line of worktrees.split("\n")) {
      if (line.startsWith("worktree ")) {
        candidates.push(join(resolve(line.slice("worktree ".length)), ".sdlc"));
      }
    }
  }
  return [...new Set(candidates)];
}

// Returns the state whose recorded worktree is exactly this checkout, plus any
// states that belong to other worktrees. Callers must never fall back to a
// foreign state: that would let one SDLC run verify another run's work.
export function findState(root) {
  const exact = [];
  const foreign = [];
  const seen = new Set();
  for (const stateDir of stateCandidates(root)) {
    const statePath = join(stateDir, "state.json");
    const realStateDir = safeRealpath(stateDir) || resolve(stateDir);
    if (seen.has(realStateDir)) continue;
    seen.add(realStateDir);
    if (!existsSync(statePath)) continue;
    const state = readJson(statePath);
    if (!state) {
      foreign.push({ stateDir, state: null, reason: "invalid state.json" });
      continue;
    }
    const record = { stateDir, state };
    const worktree = state.worktree ? safeRealpath(state.worktree) : null;
    if (worktree && worktree === safeRealpath(root)) exact.push(record);
    else foreign.push(record);
  }
  return { exact, foreign };
}

export function activeApprovalManifests(root) {
  return listActiveChanges(root)
    .map((change) => ({
      change,
      path: join(root, planningManifestPath(change)),
    }))
    .filter((entry) => existsSync(entry.path));
}

export function latestAcceptedSha(state) {
  for (const approval of [...(state.approvals || [])].reverse()) {
    if (approval.scope === "acceptance") {
      if (approval.decision === "approved" && approval.acceptedCommitSha) {
        return approval.acceptedCommitSha;
      }
      return null;
    }
  }
  return null;
}

export function aggregatePayload(manifest) {
  return JSON.stringify({
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    change: manifest.change,
    algorithm: ALGORITHM,
    taskNormalization: manifest.taskNormalization,
    artifacts: manifest.artifacts,
  });
}

export function buildManifest(root, change) {
  const changeRoot = join(root, "openspec", "changes", change);
  if (!existsSync(changeRoot)) {
    throw new Error(`change directory not found: openspec/changes/${change}`);
  }
  const files = normativeFiles(changeRoot);
  const present = new Set(files.map((path) => toPosix(relative(changeRoot, path))));
  const missing = REQUIRED_PLANNING_FILES.filter((name) => !present.has(name));
  if (missing.length > 0) {
    throw new Error(`missing required planning artifacts: ${missing.join(", ")}`);
  }
  const specFiles = files.filter((path) =>
    toPosix(relative(changeRoot, path)).startsWith("specs/"),
  );
  if (specFiles.length === 0) throw new Error("no delta spec files under specs/");

  const artifacts = files
    .map((path) => ({
      path: `openspec/changes/${change}/${toPosix(relative(changeRoot, path))}`,
      sha256: hashNormativeFile(path),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    change,
    algorithm: ALGORITHM,
    taskNormalization: TASKS_NORMALIZATION,
    generatedAt: new Date().toISOString(),
    artifacts,
  };
  manifest.aggregateSha256 = sha256Text(aggregatePayload(manifest));
  return {
    manifest,
    outPath: join(root, planningManifestPath(change)),
    changeRoot,
  };
}

export function verifyManifestAgainstState(root, state, manifestPath = null) {
  const errors = [];
  if (!state) {
    return { ok: false, errors: ["state is required"] };
  }
  const stateWorktree = state.worktree ? safeRealpath(state.worktree) : null;
  if (!stateWorktree || stateWorktree !== safeRealpath(root)) {
    errors.push(
      `state belongs to another worktree: state.worktree=${state.worktree || "<missing>"} current=${root}`,
    );
  }

  const specRef = manifestPath || (state.taskSnapshot ? state.taskSnapshot.specRef : null);
  if (!specRef) {
    return {
      ok: false,
      errors: [...errors, "state.taskSnapshot.specRef is not set; approval manifest is missing"],
    };
  }
  const manifestAbs = resolve(root, specRef);
  if (!existsSync(manifestAbs)) {
    return {
      ok: false,
      errors: [...errors, `manifest not found in worktree: ${specRef}`],
    };
  }
  const manifest = readJson(manifestAbs);
  if (!manifest) {
    return { ok: false, errors: [...errors, `invalid manifest JSON: ${specRef}`] };
  }
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    errors.push("unsupported manifest schemaVersion");
  }
  if (manifest.taskNormalization !== TASKS_NORMALIZATION) {
    errors.push(`unsupported tasks normalization: ${manifest.taskNormalization || "<missing>"}`);
  }
  if (!manifest.change || typeof manifest.change !== "string") {
    errors.push("manifest.change is required");
  }
  if (!Array.isArray(manifest.artifacts)) {
    errors.push("manifest.artifacts must be an array");
  }
  if (state.runId !== manifest.change) {
    errors.push(
      `runId/change mismatch: state.runId=${state.runId} manifest.change=${manifest.change}; ` +
        "acceptance.dotIgnorePaths uses <runId>, so they must be identical",
    );
  }
  if (!Array.isArray(manifest.artifacts)) {
    return { ok: false, errors };
  }

  const prefix = `openspec/changes/${manifest.change}/`;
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

    const activePath = join(root, artifact.path);
    if (existsSync(activePath)) {
      const actual = hashNormativeFile(activePath);
      if (actual !== artifact.sha256) {
        errors.push(`hash mismatch: ${artifact.path}`);
      }
      continue;
    }

    const changeInfo = findChangeDir(root, manifest.change);
    const archives = changeInfo.archives.filter((dir) => existsSync(join(dir, rel)));
    if (archives.length === 0) {
      errors.push(`artifact not found in active change or archive: ${artifact.path}`);
    } else if (archives.length > 1) {
      errors.push(`ambiguous archive candidate for ${artifact.path}`);
    } else {
      const actual = hashNormativeFile(join(archives[0], rel));
      if (actual !== artifact.sha256) {
        errors.push(`archived hash mismatch: ${toPosix(relative(root, join(archives[0], rel)))}`);
      }
    }
  }

  const changeInfo = findChangeDir(root, manifest.change);
  if (!changeInfo.root) {
    errors.push(`change ${manifest.change} is neither active nor a unique archive directory`);
  } else {
    const actualFiles = new Set(
      normativeFiles(changeInfo.root).map((file) => toPosix(relative(changeInfo.root, file))),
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
  } else if (sha256Text(aggregatePayload(manifest)) !== manifest.aggregateSha256) {
    errors.push("aggregateSha256 mismatch");
  }

  return {
    ok: errors.length === 0,
    errors,
    change: manifest.change,
    runId: state.runId,
    manifest: specRef,
    artifacts: manifest.artifacts.length,
    source: changeInfo.source,
    aggregateSha256: manifest.aggregateSha256,
  };
}

function normalizeText(text) {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function stripClosingSequence(title) {
  return title.replace(/[ \t]+#+[ \t]*$/, "").trim();
}

function buildFenceMask(lines) {
  const mask = Array.from({ length: lines.length }, () => false);
  let fence = null;
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      mask[i] = true;
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length) {
        fence = null;
      }
      continue;
    }
    if (match) {
      fence = match[1];
      mask[i] = true;
    }
  }
  return mask;
}

function sectionText(lines, mask, title) {
  const header = lines.findIndex(
    (line, index) =>
      !mask[index] && new RegExp(`^##\\s+${title}(?:[ \\t]+#+)?\\s*$`, "i").test(line),
  );
  if (header === -1) return null;
  let end = lines.length;
  for (let i = header + 1; i < lines.length; i += 1) {
    if (!mask[i] && /^##\s+/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines
    .slice(header + 1, end)
    .join("\n")
    .trim();
}

function parseRequirementBlocks(lines, mask, start, end) {
  const blocks = [];
  let i = start;
  while (i < end) {
    while (i < end && !(!mask[i] && REQUIREMENT_HEADER.test(lines[i]))) i += 1;
    if (i >= end) break;
    const header = lines[i];
    const match = header.match(REQUIREMENT_HEADER);
    const name = stripClosingSequence(match[1]);
    const body = [header];
    i += 1;
    while (
      i < end &&
      !(!mask[i] && REQUIREMENT_HEADER.test(lines[i])) &&
      !(!mask[i] && /^##\s+/.test(lines[i]))
    ) {
      body.push(lines[i]);
      i += 1;
    }
    blocks.push({ name, raw: body.join("\n").trimEnd() });
  }
  return blocks;
}

export function parseBaseSpec(text) {
  const normalized = normalizeText(text);
  const lines = normalized.split("\n");
  const mask = buildFenceMask(lines);
  const requirements = new Map();
  const duplicates = [];
  const header = lines.findIndex((line, index) => !mask[index] && REQUIREMENTS_SECTION.test(line));
  let start = 0;
  let end = lines.length;
  if (header !== -1) {
    start = header + 1;
    for (let i = start; i < lines.length; i += 1) {
      if (!mask[i] && /^##\s+/.test(lines[i])) {
        end = i;
        break;
      }
    }
  }
  for (const block of parseRequirementBlocks(lines, mask, start, end)) {
    if (requirements.has(block.name)) duplicates.push(block.name);
    requirements.set(block.name, block.raw);
  }
  return {
    text: normalized,
    purpose: sectionText(lines, mask, "Purpose"),
    requirements,
    duplicates,
  };
}

function splitTopLevelSections(lines, mask) {
  const sections = [];
  let current = null;
  for (let i = 0; i < lines.length; i += 1) {
    if (mask[i]) continue;
    const match = lines[i].match(/^##\s+(.+?)\s*$/);
    if (!match) continue;
    if (current) {
      current.end = i;
      sections.push(current);
    }
    current = {
      title: stripClosingSequence(match[1]),
      start: i + 1,
      end: lines.length,
    };
  }
  if (current) sections.push(current);
  return sections;
}

export function parseDeltaSpec(text) {
  const normalized = normalizeText(text);
  const lines = normalized.split("\n");
  const mask = buildFenceMask(lines);
  const added = new Map();
  const modified = new Map();
  const removed = [];
  const renamed = [];
  const duplicates = [];

  for (const section of splitTopLevelSections(lines, mask)) {
    const title = section.title.toLowerCase();
    if (!DELTA_TITLES.has(title)) continue;
    if (title === "added requirements" || title === "modified requirements") {
      const target = title === "added requirements" ? added : modified;
      for (const block of parseRequirementBlocks(lines, mask, section.start, section.end)) {
        if (added.has(block.name) || modified.has(block.name)) {
          duplicates.push(block.name);
        }
        target.set(block.name, block.raw);
      }
    } else if (title === "removed requirements") {
      for (let i = section.start; i < section.end; i += 1) {
        if (mask[i]) continue;
        const header = lines[i].match(REQUIREMENT_HEADER);
        if (header) {
          removed.push(stripClosingSequence(header[1]));
          continue;
        }
        const bullet = lines[i].match(/^\s*[-*+]\s*`?###\s*Requirement:\s*(.+?)`?\s*$/);
        if (bullet) removed.push(stripClosingSequence(bullet[1]));
      }
    } else if (title === "renamed requirements") {
      let pending = null;
      for (let i = section.start; i < section.end; i += 1) {
        if (mask[i]) continue;
        const from = lines[i].match(/^\s*[-*+]?\s*FROM:\s*`?###\s*Requirement:\s*(.+?)`?\s*$/);
        const to = lines[i].match(/^\s*[-*+]?\s*TO:\s*`?###\s*Requirement:\s*(.+?)`?\s*$/);
        if (from) {
          if (pending) duplicates.push(pending);
          pending = stripClosingSequence(from[1]);
        } else if (to) {
          if (!pending) {
            duplicates.push(`unpaired TO: ${stripClosingSequence(to[1])}`);
          } else {
            renamed.push({ from: pending, to: stripClosingSequence(to[1]) });
            pending = null;
          }
        }
      }
      if (pending) duplicates.push(`unpaired FROM: ${pending}`);
    }
  }

  return {
    text: normalized,
    purpose: sectionText(lines, mask, "Purpose"),
    added,
    modified,
    removed,
    renamed,
    duplicates,
  };
}

function hasDeltaHeaders(text) {
  return /^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\s*$/im.test(text);
}

function verifyCapability({ capability, acceptedText, finalText, deltaText, errors }) {
  const delta = parseDeltaSpec(deltaText);
  for (const name of delta.duplicates) {
    errors.push(`${capability}: duplicate or invalid delta requirement ${name}`);
  }
  const accepted = acceptedText === null ? null : parseBaseSpec(acceptedText);
  const final = finalText === null ? null : parseBaseSpec(finalText);
  if (accepted) {
    for (const name of accepted.duplicates) {
      errors.push(`${capability}: duplicate requirement in accepted base spec ${name}`);
    }
  }
  if (final) {
    for (const name of final.duplicates) {
      errors.push(`${capability}: duplicate requirement in final base spec ${name}`);
    }
    if (hasDeltaHeaders(final.text)) {
      errors.push(`${capability}: delta section headers remain in final base spec`);
    }
  }

  const added = [...delta.added.keys()];
  const modified = [...delta.modified.keys()];
  const removed = new Set(delta.removed);
  const renamedFrom = new Set(delta.renamed.map((pair) => pair.from));
  const renamedTo = new Set(delta.renamed.map((pair) => pair.to));

  if (!final) {
    if (added.length > 0 || modified.length > 0 || delta.renamed.length > 0) {
      errors.push(`${capability}: final base spec is missing`);
    } else if (
      accepted &&
      delta.removed.length > 0 &&
      accepted.requirements.size !== delta.removed.length
    ) {
      errors.push(`${capability}: base spec deleted but not all requirements were removed`);
    }
    return;
  }

  if (!accepted) {
    if (modified.length > 0) {
      errors.push(`${capability}: new capability cannot MODIFY a missing requirement`);
    }
    if (delta.purpose !== null && final.purpose !== delta.purpose) {
      errors.push(`${capability}: new capability Purpose differs from delta`);
    }
    const expected = new Set([...added, ...renamedTo]);
    for (const [name, raw] of delta.added) {
      if (!final.requirements.has(name)) {
        errors.push(`${capability}: missing ADDED requirement ${name}`);
      } else if (final.requirements.get(name) !== raw) {
        errors.push(`${capability}: ADDED requirement differs ${name}`);
      }
    }
    for (const pair of delta.renamed) {
      if (final.requirements.has(pair.from)) {
        errors.push(`${capability}: RENAMED source still present ${pair.from}`);
      }
      if (!final.requirements.has(pair.to)) {
        errors.push(`${capability}: RENAMED target missing ${pair.to}`);
      }
    }
    for (const name of final.requirements.keys()) {
      if (!expected.has(name)) {
        errors.push(`${capability}: unexpected requirement in new base spec ${name}`);
      }
    }
    return;
  }

  if (final.purpose !== accepted.purpose) {
    errors.push(`${capability}: Purpose changed during archive`);
  }

  const touched = new Set([...added, ...modified, ...removed, ...renamedFrom, ...renamedTo]);
  for (const [name, raw] of accepted.requirements) {
    if (touched.has(name)) continue;
    if (!final.requirements.has(name)) {
      errors.push(`${capability}: untouched requirement removed ${name}`);
    } else if (final.requirements.get(name) !== raw) {
      errors.push(`${capability}: untouched requirement changed ${name}`);
    }
  }

  for (const [name, raw] of delta.added) {
    if (accepted.requirements.has(name)) {
      errors.push(`${capability}: ADDED requirement already exists ${name}`);
    }
    if (!final.requirements.has(name)) {
      errors.push(`${capability}: missing ADDED requirement ${name}`);
    } else if (final.requirements.get(name) !== raw) {
      errors.push(`${capability}: ADDED requirement differs ${name}`);
    }
  }

  for (const [name, raw] of delta.modified) {
    if (!accepted.requirements.has(name)) {
      errors.push(`${capability}: MODIFIED requirement missing in accepted base ${name}`);
    }
    if (!final.requirements.has(name)) {
      errors.push(`${capability}: missing MODIFIED requirement ${name}`);
    } else if (final.requirements.get(name) !== raw) {
      errors.push(`${capability}: MODIFIED requirement differs ${name}`);
    }
  }

  for (const name of delta.removed) {
    if (final.requirements.has(name)) {
      errors.push(`${capability}: REMOVED requirement still present ${name}`);
    }
  }

  for (const pair of delta.renamed) {
    if (!accepted.requirements.has(pair.from)) {
      errors.push(`${capability}: RENAMED source missing in accepted base ${pair.from}`);
    }
    if (final.requirements.has(pair.from)) {
      errors.push(`${capability}: RENAMED source still present ${pair.from}`);
    }
    if (!final.requirements.has(pair.to)) {
      errors.push(`${capability}: RENAMED target missing ${pair.to}`);
    } else if (
      !delta.modified.has(pair.to) &&
      accepted.requirements.has(pair.from) &&
      final.requirements.get(pair.to) !== accepted.requirements.get(pair.from)
    ) {
      errors.push(`${capability}: RENAMED requirement content changed ${pair.to}`);
    }
  }

  const allowed = new Set(
    [...accepted.requirements.keys()].filter(
      (name) => !removed.has(name) && !renamedFrom.has(name),
    ),
  );
  for (const name of added) allowed.add(name);
  for (const name of renamedTo) allowed.add(name);
  for (const name of final.requirements.keys()) {
    if (!allowed.has(name)) {
      errors.push(`${capability}: unexpected requirement in base spec ${name}`);
    }
  }
}

export function verifyBaseSpecs(root, state) {
  if (!state) return { ok: false, errors: ["state is required"] };
  const accepted = latestAcceptedSha(state);
  if (!accepted) {
    return {
      ok: true,
      skipped: true,
      reason: "no acceptance approval yet",
      acceptedCommitSha: null,
    };
  }
  const change = state.runId;
  const changeInfo = findChangeDir(root, change);
  if (!changeInfo.root) {
    return {
      ok: false,
      errors: [
        `change ${change} is neither active nor a unique archive directory; cannot verify base specs`,
      ],
      acceptedCommitSha: accepted,
    };
  }

  const changed = gitDiffNames(root, accepted, "HEAD", ["openspec/specs"]);
  if (changed === null) {
    return {
      ok: false,
      errors: [`cannot compute git diff ${accepted}..HEAD for openspec/specs`],
      acceptedCommitSha: accepted,
    };
  }

  if (changeInfo.source === "active") {
    return {
      ok: changed.length === 0,
      errors:
        changed.length === 0 ? [] : [`base specs changed before archive: ${changed.join(", ")}`],
      change,
      source: "active",
      acceptedCommitSha: accepted,
      capabilities: 0,
    };
  }

  const deltaDir = join(changeInfo.root, "specs");
  const deltaFiles = walkMarkdown(deltaDir);
  if (deltaFiles.length === 0) {
    return {
      ok: changed.length === 0,
      errors:
        changed.length === 0 ? [] : [`base specs changed without a delta: ${changed.join(", ")}`],
      change,
      source: "archive",
      acceptedCommitSha: accepted,
      capabilities: 0,
      changedPaths: changed,
    };
  }

  const capabilities = deltaFiles.map((file) => {
    const capability = toPosix(relative(deltaDir, dirname(file)));
    return {
      capability,
      deltaPath: file,
      basePath: `openspec/specs/${capability}/spec.md`,
    };
  });
  const expected = new Set(capabilities.map((item) => item.basePath));
  const errors = [];
  for (const path of changed) {
    if (!expected.has(path)) {
      errors.push(`unexpected base spec change outside accepted delta: ${path}`);
    }
  }

  for (const item of capabilities) {
    const acceptedText = gitShow(root, accepted, item.basePath);
    const finalPath = join(root, item.basePath);
    const finalText = existsSync(finalPath) ? readFileSync(finalPath, "utf8") : null;
    try {
      verifyCapability({
        capability: item.capability,
        acceptedText,
        finalText,
        deltaText: readFileSync(item.deltaPath, "utf8"),
        errors,
      });
    } catch (error) {
      errors.push(`${item.capability}: ${error.message}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    change,
    source: "archive",
    acceptedCommitSha: accepted,
    capabilities: capabilities.length,
    changedPaths: changed,
  };
}

export function describeForeignStates(foreign) {
  if (foreign.length === 0) return "no state found anywhere";
  return foreign
    .map(
      (item) => `${item.state?.runId || "<unknown>"} at ${item.state?.worktree || item.stateDir}`,
    )
    .join("; ");
}

function noStateError(root, active, foreign) {
  const activeText =
    active.length > 0
      ? `active approval manifest(s): ${active.map((item) => item.change).join(", ")}`
      : "explicit manifest/change requested";
  return [
    `no state for this worktree (${root}); ${activeText}`,
    `foreign states are not used: ${describeForeignStates(foreign)}`,
  ];
}

export function verifyManifestForRoot(root, options = {}) {
  const { exact, foreign } = findState(root);
  if (exact.length > 1) {
    return {
      ok: false,
      errors: exact.map(
        (item) =>
          `ambiguous state for this worktree: runId=${item.state.runId} stateDir=${item.stateDir}`,
      ),
    };
  }
  if (exact.length === 0) {
    const active = activeApprovalManifests(root);
    const explicit = Boolean(options.manifest || options.change);
    if (active.length > 0 || explicit) {
      return { ok: false, errors: noStateError(root, active, foreign) };
    }
    return { ok: true, skipped: true, reason: "no active SDLC run" };
  }
  const manifestPath =
    typeof options.manifest === "string" ? resolve(root, options.manifest) : null;
  return verifyManifestAgainstState(root, exact[0].state, manifestPath);
}

export function verifyBaseSpecsForRoot(root) {
  const { exact, foreign } = findState(root);
  if (exact.length > 1) {
    return {
      ok: false,
      errors: exact.map(
        (item) =>
          `ambiguous state for this worktree: runId=${item.state.runId} stateDir=${item.stateDir}`,
      ),
    };
  }
  if (exact.length === 0) {
    const active = activeApprovalManifests(root);
    if (active.length > 0) {
      return { ok: false, errors: noStateError(root, active, foreign) };
    }
    return { ok: true, skipped: true, reason: "no active SDLC run" };
  }
  return verifyBaseSpecs(root, exact[0].state);
}
