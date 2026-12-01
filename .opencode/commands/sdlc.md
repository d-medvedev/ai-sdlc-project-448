---
description: Run or resume the SDLC orchestrator (entry trigger only; RU canonical sentence below is byte-identical to SKILL §0 — F-30; EN below is a marked translation of it)
---

КАНОН-ВХОДА (F-07, F-30 — дословно один; grep-проверка подстроки «Активное изменение (running|waiting-human|stopped|blocked):» обязана находить её в SKILL §0, команде, архитектуре §Контракт, README §Запуск, сценариях §канон; EN в команде/роли — помеченный перевод канонической RU-строки):
«Активное изменение (running|waiting-human|stopped|blocked): `/sdlc` без аргументов возобновляет текущий процесс (второй процесс не создаётся — T15); `/sdlc <файл задачи>` отклоняется в любом из активных статусов (тот же или другой файл — одинаково), состояние и снимок не меняются, событие rejection-entry, человеку — активный runId и команда восстановления. Свободный вход только при отсутствии активного изменения (ready|completed): `/sdlc <файл задачи>` — новое изменение; `/sdlc` без активного изменения — blocked + вопрос человеку. stopped и blocked — активные состояния (запрет нового запуска в обоих, F-07 поправка).»

EN (translation of the canonical RU sentence above; only the RU form is byte-identity checked): active change (running|waiting-human|stopped|blocked): `/sdlc` with no arguments resumes the current run (no second process — T15); `/sdlc <task file>` is rejected in any active status (same or different file — identically), state and snapshot unchanged, rejection-entry event, human told active runId and resume command. Free entry only with no active change (ready|completed): `/sdlc <task file>` starts a new change; `/sdlc` with no active change → blocked + human question. stopped and blocked are both active states (launch forbidden in either, F-07 amendment).

Entry trigger only. Workflow content is NOT in this file (single source: `.opencode/skills/sdlc-workflow/SKILL.md`; full stopped/blocked/waiting-human semantics live in SKILL §1.2 only, F-33). The role file holds role/authority only (pointer to SKILL §1.2, no semantics duplication).

1. Read the role explicitly: `.opencode/agents/sdlc-orchestrator.md`.
2. Read the workflow explicitly: `.opencode/skills/sdlc-workflow/SKILL.md` and execute its stages.
3. All state/events, hashes, approvals, findings, metrics, evidence and GitHub publication go through `.opencode/sdlc/sdlc`. Do not edit `.sdlc/state.json` or `.sdlc/events.jsonl` manually; do not publish the Issue manually. `sdlc state read --summary` is the context entry point; `sdlc --help` lists the deterministic commands.
