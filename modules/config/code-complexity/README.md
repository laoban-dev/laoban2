# Code complexity measurements

The quality collector uses shared source discovery and reads language facts
through an injected adapter. The TypeScript adapter parses authored TS and JS
(including JSX/TSX); the aggregation is language-independent.

| Metric | Numeric observation |
| --- | --- |
| if-statements | Number of AST if statements (else-if counts separately) |
| switch-statements | Number of AST switch statements, not cases |
| file-length | Number of files with more than 300 code lines |
| function-length | Number of non-React functions with more than 10 code lines |
| react-function-length | Number of React candidates with more than 30 code lines |

Code lines are physical lines containing parsed tokens, including delimiters
and nonblank lines in multiline literals, not blank or comment-only lines.
Function length is inclusive of its signature, body, closing delimiters and
nested functions. Branches are attributed to their nearest enclosing function
(or file scope); no branch is counted twice in file totals. Ternaries, implicit
control flow and switch cases are not if statements. Bodyless declarations are
not functions for these measurements. React candidates are named PascalCase
functions or anonymous default exported functions whose own return directly
produces JSX (including common conditional JSX expressions); this is a
syntax heuristic, not type-level React detection.

Module-owned sources only, as for architecture. Tests, specs and test support
have separate observations from production/tooling; dependency, generated,
declaration and fixture directories are excluded. The shared walker respects
project ignore rules. Files outside declared modules are not counted.
Unsupported language or failed reads/parses make acquisition incomplete and
prevent publication of partial numeric observations as complete history.

`laoban admin metrics check` shows counts by component and category, workspace
totals, file/function length distributions and the five highest hotspots per
enabled metric in each category. `--json` exposes raw files, branch locations,
function lengths, modules and components as well as workspace totals. The
ordinary qualityCheck script records that evidence in the existing archive and
records complete additive counts in session history, under scopes such as
`complexity.if-statements.production:configuration` and
`complexity.function-length.test:configuration`. Workspace totals, raw lengths
and distributions remain structured evidence rather than duplicate numeric
observations.

Use monitor to establish visibility without debt warnings or enforcement.
No aggregate score, complexity target for a person, or automatic change to
ratchet allowances is implied by these measurements.
