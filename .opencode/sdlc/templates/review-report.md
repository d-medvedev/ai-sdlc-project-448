# Review report template

<!-- sdlc:findings
{
  "schemaVersion": 1,
  "reviewKind": "spec|code",
  "attempt": 1,
  "verdict": "accept|changes-required",
  "shaAtReview": "<40-char git SHA>",
  "findings": [
    {
      "id": "<stable-finding-id>",
      "severity": "high|medium|low",
      "title": "<short title>",
      "path": "<relative product path>",
      "line": 1,
      "status": "open"
    }
  ],
  "closes": ["<finding-id closed by this attempt>"]
}
-->

## Verdict

`accept` or `changes-required` with a short rationale grounded in the reviewed SHA/diff.

## Findings

One entry per finding, matching the machine-readable block. A finding may be closed
only by a later review of the same kind after the human decision was recorded.

## Evidence / limits

Reviewed SHA, diff scope, commands or documents read, and any residual limitation.
No absolute paths, tokens, secrets or full dialogs.
