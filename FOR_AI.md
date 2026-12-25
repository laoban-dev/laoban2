# Working with Laoban 2

This is an operational guide for AI contributors and reviewers. The README,
module documentation, authored configuration and tests describe the implemented
product. Follow the user's requested scope; do not treat a proposed feature as
an implemented one.

## Understand the workspace

Run commands from the repository root (or use the command's directory option).
For this development checkout use `pnpm laoban`; for an installed copy use
`laoban`. Do not require compiled workspace artifacts for development reviews.

```powershell
pnpm laoban admin components
pnpm laoban admin module-graph --json
pnpm laoban admin metrics check --json
pnpm laoban debt types --json
pnpm laoban debt --include-out-of-scope --json
```

The sources of truth are:

| File | Meaning |
| --- | --- |
| `.laoban/components.yaml` | Declared components and their intended dependencies |
| `module.laoban.yaml` | Module identity, component membership and authored dependencies |
| `.laoban/metrics.yaml` | Quantitative quality policy and ratchet baselines |
| `.laoban/debt-types.yaml` | Inherited and locally overridden qualitative review vocabulary |
| `.laoban/debt.yaml` | Known qualitative debt, grouped by declared component |

Resolve debt types using the CLI, not by reading only the local definitions:
parents can supply descriptions and scope. Read the relevant module source,
tests and README before making a judgement.

## Technical debt review

A debt review maintains knowledge, not a queue of tasks. Unless the user asks
for a read-only review, update the debt inventory when asked to conduct a
technical debt review. Do not fix the implementation as part of that review
unless the user asks for fixes.

1. Establish the review scope (whole workspace, selected components, or debt
   types). Record the Git revision and whether the working tree is dirty. Do
   not claim that uncommitted changes were verified at HEAD.
2. Read the effective debt types and all existing findings, including those out
   of scope. Review in-scope types using their descriptions. If a type is out
   of scope, preserve its existing entries; do not treat it as resolved or
   proactively review it unless asked.
3. Inspect the relevant source, tests, authored configuration and available
   quality evidence. Confirm existing findings in the reviewed scope; identify
   genuine new findings. Distinguish evidence from conjecture.
4. Update the existing finding when it represents the same problem. Add one
   new finding for each distinct actionable deficiency; do not create a
   finding for every occurrence of the same systemic problem. Use a stable
   meaningful identifier, and check for duplication across components.
5. Remove a finding only when the reviewed implementation and evidence
   establish its resolution. Explain the evidence in the review report or
   commit message; Git preserves the historical inventory. Never remove a
   finding merely because it was not reviewed, is inconvenient or is outside
   the current scope.
6. Validate the inventory through Laoban and report the changes and any
   remaining uncertainty.

Choose the component responsible for the deficiency, using the name declared
in `.laoban/components.yaml`. Include other affected modules as context.
Use an existing effective type. If none fits, report the vocabulary gap and
propose a new definition rather than silently inventing a category.

Focus on meaningful deficiencies in architecture, maintainability,
verification or other in-scope types. A stylistic preference, speculative
feature request or unconfirmed suspicion is not technical debt. A failing
numeric metric is already quantitative evidence: add a qualitative finding
only if it captures a distinct underlying issue or judgement worth retaining.

## Recording a finding

Edit `.laoban/debt.yaml`, not generated reports. Do not edit the type
definitions, scope, component definitions or metrics policy simply to make
the inventory or checks pass.

Example only (not a finding about the current code):

```yaml
execution:
  inconsistent-failure-reporting:
    type: error-handling
    description: >
      Different executors report equivalent failures differently.
    impact: medium
    evidence: >
      At the reviewed revision, identify the relevant source paths,
      symbols and observed behaviour here.
    resolution: >
      Equivalent failures produce consistent structured diagnostics,
      verified by tests covering the affected executors.
    affectedModules:
      - '@laoban/example-executor'
```

The component, identifier, type and non-empty description are required.
`impact`, `evidence`, `resolution` and `affectedModules` are optional.
Use low, medium or high impact consistently; explain the consequence rather
than assigning priority by guesswork. Provide evidence and recognisable
resolution conditions wherever possible. Evidence can cite relative
repository paths and symbols, test names, commands and their results.
Include exact revisions for historical observations, and clearly label
working-tree-only evidence.

Record what is deficient and what would make it no longer deficient; do not
prescribe a detailed implementation plan. Do not add unsupported YAML fields
(such as status, assignee, story points or sprint).

## Validate and report

```powershell
pnpm laoban debt --include-out-of-scope --json
pnpm laoban debt --summary
git diff -- .laoban/debt.yaml
```

A successful debt command validates authored knowledge; it does not prove
that the code is debt-free. An empty inventory means no recorded findings.
The summary normally excludes deferred types. The inclusive JSON view is
the appropriate complete inventory for review.

Report the reviewed scope, revision, added/updated/resolved findings, retained
findings, and anything you could not verify. For a partial review, do not
claim whole-project coverage. Never claim a check passed if it was not run
or could not acquire evidence.

## When asked to fix technical debt

- Keep changes small and within the requested scope. Use the finding's
  resolution criteria to recognise success.
- Preserve module boundaries and the project's declared architecture. Prefer
  reusable, pure behaviour with injected capabilities at boundaries.
- Change authored configuration/templates/module descriptors rather than
  patching managed output to bypass its source of truth.
- Add regression tests that demonstrate the defect and its resolution. Run
  targeted tests, the relevant Laoban check and quality inspection as
  appropriate. Report the results and any unrun checks honestly.
- Reassess the finding only after verification. Do not weaken tests, disable
  policies, change architectural exceptions or accept a worse ratchet to make
  a fix look successful. Changing enforcement, scope or accepted ratchet
  baselines (including `ratchet --force`) is a separate explicit decision by
  the project owner.
- Do not publish, sign, release, or commit on the user's behalf unless asked.

The objective is to make evidence of improvement cheap and reliable:
if you can verify it, you can build it.


## Delivering changes

When asked for a delivery ZIP, follow the self-contained
[AI delivery instructions](.laoban/AI_DELIVERY.md).
Use the actual Git revision recorded in the review ZIP, preserve the thread and
change IDs during a rebase, and increment the attempt. For a legacy snapshot
without Git metadata, record the snapshot name and a null revision. Include the
patch and explanatory commit message as data; do not include executable commands.
Report the tests actually run and any limitations. Never change metrics policy
just to pass verification. The user controls integration by invoking receive, which commits before checking.
