# Architecture policies

Pure, language-independent evaluation of component contracts, module roles,
dependency facts and source facts. `acquireAndCheckArchitecture` coordinates
injected acquisition without importing a filesystem or language parser.
Discovery, ownership and read/analysis composition are provided by
[@laoban/source-analysis](../source-analysis/README.md); the architecture
module retains policy-specific selection and interpretation.
`evaluateArchitecture` evaluates acquired facts and returns structured violations
and justified exceptions.

The language adapter contract is `LanguageAcquirer`. Its dependency function
can use authored module metadata or read a workspace-relative manifest through
the injected reader. The source functions select and analyse language-specific
source files. A language may also supply optional `globals` facts for
technology-specific ambient dependencies, without an import. The hexagonal
policy reports these as `external-global` for behaviour and composition modules
and permits them in adapters. Unsupported or failed acquisition is a finding,
not a zero result.
Language conformance is independent of production source selection. A language
adapter may supply `nonConformingSourceFile` to classify an owned module-relative
path without reading its content. When enabled, a missing classifier is incomplete
acquisition, not a zero count. One finding per non-conforming file participates in
the existing per-component metric; no role exempts code from the language rule.

Register adapters at the application composition root; do not add language
branches to the policy evaluator.

See the workspace README for opt-in settings, role directions and exceptions.

`architectureMeasurements` projects each enabled policy into a component count,
including zero and the reserved workspace/unassigned scopes. Acquisition failures
remain distinct from debt and make the affected measurement incomplete. Metric
definitions set lower-is-better and a zero target. Enforcement and baseline
changes belong to @laoban/quality-metrics, not the architecture evaluator.
