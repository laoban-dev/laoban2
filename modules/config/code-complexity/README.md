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
| cyclomatic-complexity | Sum of excess cyclomatic complexity above 10 per function |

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

Cyclomatic complexity starts at one per function and adds one for each
directly owned if (including else-if), conditional expression, for/for-in/
for-of/while/do loop, catch, and non-default switch case. Short-circuit
operators `&&`, `||`, `??` and their logical assignments also add one.
Optional access, default initialisers, implicit exceptions, switch default,
and the switch itself do not add a decision. A nested function owns its own
decisions; file-level code has no per-function score. This is a documented
syntax-based measure, not a full control-flow graph analysis.

Both React and ordinary functions have the same cyclomatic threshold of 10.
The ratchet sums `max(0, cyclomaticComplexity - 10)` independently for each
production/test component. New low-complexity functions do not consume any
allowance, and improvements to already complex functions reduce excess even
if they remain above the threshold. The raw score of every function, the
number above 10, and ranked function hotspots remain visible. The rate is
excess per 100 functions (not a percentage and not an enforcement metric).

Module-owned sources only, as for architecture. Tests, specs and test support
have separate observations from production/tooling; dependency, generated,
declaration and fixture directories are excluded. The shared walker respects
project ignore rules. Files outside declared modules are not counted.
Unsupported language or failed reads/parses make acquisition incomplete and
prevent publication of partial numeric observations as complete history.

`laoban admin metrics check` shows counts by component and category, workspace
totals, file/function length distributions and the five highest hotspots per
enabled metric in each category. Branch hotspots include both files and
functions (directly attributed statements, not nested callbacks). A separate
rate table shows if/switch statements per 100 code lines, percentage of files
over 300 lines, ordinary functions over 10 lines and React candidates over 30
lines, plus excess cyclomatic complexity per 100 functions. Zero denominators are unavailable (—), not zero rates.

Use `--by module` for module grouping, `--component <regex>` or
`--module <regex>` for a selected text view, and `--top <count>` to choose the
hotspot count (0 suppresses hotspots). Selection never alters measurements,
policy decisions or recorded evidence; JSON always represents the full
workspace and does not accept text presentation options. `--json` exposes raw files, branch locations,
function lengths and cyclomatic scores, modules and components as well as workspace totals. The
ordinary qualityCheck script records that evidence in the existing archive and
records complete additive counts in session history, under scopes such as
`complexity.if-statements.production:configuration` and
`complexity.function-length.test:configuration` and
`complexity.cyclomatic-complexity.production:configuration`. Workspace totals, raw lengths
and distributions remain structured evidence rather than duplicate numeric
observations. Complete additive denominators are recorded under
`complexity-size.<size>.<category>:<component>` (files, lines, functions,
ordinary-functions and react-functions), separate from the configurable
complexity policies. Rates are derived, never summed or ratcheted.

## Historical comparison

```sh
laoban admin metrics --compare
laoban admin metrics --compare --session <current-session>
laoban admin metrics --compare --against <earlier-session> --json
```

The default script is qualityCheck (use `--script releasePreflight` for
release preflight). The current snapshot is the latest matching observed
session or the selected exact session. The automatic baseline is the latest
earlier single workspace quality report in the same project with successful
recorded session/invocation results and a clean revision matching its
completion evidence, distinct from the current clean revision. Nested check
invocations use their own recorded Git start and the enclosing session's end
when the invocation has no end snapshot. This is recorded revision evidence,
not proof that every project's tests were run. An explicit earlier
`--against` session can be unverified; its evidence is labelled accordingly.
Multiple workspace reports in one session are ambiguous, not additive.

Missing values (including size observations from older versions) are
displayed as —, represented as null in JSON, and have no delta. Workspace
comparison totals are display-only when both samples cover the same component
scopes; rates require the corresponding denominator coverage. No historical
counts are fabricated and no files are reanalysed for comparison. If no
verified baseline exists, the command explains why instead of choosing an
unrelated or dirty revision.

Use monitor to establish visibility without debt warnings or enforcement.
No aggregate score, complexity target for a person, or automatic change to
ratchet allowances is implied by these measurements.

## Cyclomatic ratchet

Enable `complexity.cyclomatic-complexity` with `enforcement: ratchet` in
`.laoban/metrics.yaml` and initialise its values using
`laoban admin metrics ratchet --initial` on the intended baseline. Existing
initialised ratchets are not changed by that operation. Use
`laoban admin metrics ratchet --tighten` to accept improvements; a regression
does not silently raise the allowance. An improvement in another component or
category cannot offset a regression, but within one scope the aggregate
can hide individual regressions. Use ranked hotspots to focus review rather
than treating the threshold as an instruction to mechanically split functions.
