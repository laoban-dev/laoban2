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

The `publish-dependency` policy is a pure check over module metadata and
internal dependency edges. It uses the same publication default as the release
guard (missing means true, otherwise only boolean true enables publication).
Production and peer links from enabled modules must target enabled modules;
development-only links are exempt. Like the components policy it needs no
language adapter or source acquisition. It measures declared publication intent,
not whether a registry has received the package.

See the workspace README for opt-in settings, role directions and exceptions.

`architectureMeasurements` projects each enabled policy into a component count,
including zero and the reserved workspace/unassigned scopes. Acquisition failures
remain distinct from debt and make the affected measurement incomplete. Metric
definitions set lower-is-better and a zero target. Enforcement and baseline
changes belong to @laoban/quality-metrics, not the architecture evaluator.


## Membership

The `membership` policy validates resolved module membership without
acquiring source files or language adapters. A project can declare:

```yaml
# .laoban/laoban.yaml
architecture:
  roles: [Portable, Application, Infrastructure, Assembly, Test]
  requireRole: true
  requireComponent: true
```

```yaml
# .laoban/metrics.yaml
architecture:
  membership:
    enforcement: gate
```

Names are case-sensitive. Components are declared once in
`.laoban/components.yaml`; no dependency rules are needed to use membership.
All three settings are optional. The requirements default to false; enabling
membership alone permits missing assignments unless explicitly required.
`requireRole: true` requires a non-empty vocabulary of distinct names.
An explicitly empty vocabulary permits missing roles but no assigned roles.
Unknown assigned components and roles (when a role vocabulary exists) are
findings. Role and component checks are independent. Use the normal
`monitor`, `warning`, `ratchet`, `gate` or `ignore` setting. Projects that
do not enable membership retain their existing enforcement. Run
`laoban admin metrics check` for the existing quality verdict and actionable
membership findings (module, descriptor and permitted values), or
`laoban admin architecture --by module` for the architecture drill-down.
Invalid project configuration is rejected before measurement; a missing or
unknown valid scalar assignment is a membership finding, not a schema error.
The legacy `components` policy still validates component membership if
`membership` is not enabled; when both are enabled, only the membership
policy produces those findings. The specialised hexagonal dependency policy
continues to recognise behaviour, adapter and composition; do not enable
it for unrelated role models.
