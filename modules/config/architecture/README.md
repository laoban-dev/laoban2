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


## Dependency policies

The independent `role-dependency` metric evaluates the authored module links
against a project-specific permission matrix. For example:

```yaml
# .laoban/laoban.yaml
architecture:
  roles: [domain, connector, verification]
  requireRole: true
  requireComponent: true
  roleDependencies:
    domain: [domain]
    connector: [domain]
    verification: [domain, connector, verification]
  componentGraph:
    excludeRoles: [verification]
    includeScopes: [production, peer]
```

```yaml
# .laoban/metrics.yaml
architecture:
  membership: {enforcement: gate}
  role-dependency: {enforcement: ratchet}
  components: {enforcement: gate}
```

A role matrix requires a non-empty vocabulary, an explicit row for every
declared role, and arrays of distinct, known target roles. An empty row denies
all outgoing dependencies. Role names are case-sensitive; self-dependencies
between modules sharing a role must be explicitly permitted. An enabled
`role-dependency` policy requires a matrix. All three authored link categories
are checked independently: a forbidden link in two scopes is two findings.
Missing or unknown module roles are handled by `membership`; unknown target
modules are handled by `components`. Enable these policies together for complete
validation. The specialised hexagonal policy retains its built-in roles,
default behaviour role and development-scope exemption; it shares the
permission test, not the project matrix.

Component graph selection is optional and independent of the role matrix.
Its fields are arrays:

| Field | Meaning | Default |
| --- | --- | --- |
| `includeScopes` | Include only these scopes | production, peer, development |
| `excludeScopes` | Remove these scopes from the included set | none |
| `excludeRoles` | Drop edges incident to either endpoint with a listed role | none |

Scopes are `production` (`links`), `peer` (`peerLinks`), and `development`
(`devLinks`). Unknown names, fields and duplicate entries are configuration
errors. An explicit empty include list selects no component edges; exclusions
take precedence over inclusions. An unassigned module is not excluded by a role
filter. The selected graph drives direct component permission checks, justified
exceptions and observed component cycles consistently. Exceptions permit exact
edges as before, not cycles, and are not reported for excluded edges.

The full module graph still drives unknown-link detection and module-cycle
checks. Declared component definitions, permissions and cycles and module
membership are validated independently of the selected graph. Selection never
affects scheduling, impact, publication, role dependency or source policies.
With no selector, all authored link categories participate as before.

Both metadata policies use the existing zero-target per-component quality counts,
including ratchets, structured evidence, and session reports. See
`laoban admin architecture --by module` and `laoban admin quality check --json`;
no language adapters or source reads are needed. Initialise a new ratchet
explicitly using `laoban admin quality ratchet --initial`.


## Module conventions

Two independent, opt-in policies reuse the module inventory, structured
findings and quality lifecycle. They are language-independent and do not
walk or parse source files.

```yaml
# .laoban/components.yaml
domain:
  description: Domain contracts and behaviour
  directories: [modules/domain, legacy/domain]
  dependsOn: []
```

```yaml
# .laoban/laoban.yaml
architecture:
  requireComponent: true
  requiredModuleFiles: [README.md, docs/contract.md]
```

```yaml
# .laoban/metrics.yaml
architecture:
  membership: {enforcement: gate}
  component-ownership: {enforcement: gate}
  required-module-files: {enforcement: ratchet}
```

- `component-ownership` restricts a module's declared component to its
  configured directory roots. When enabled all components must specify a
  non-empty list. Roots are workspace-relative, case-sensitive canonical
  paths; `.` explicitly denotes the whole workspace. Exact roots and
  segment-aware descendants match. Overlap is allowed (the declared
  membership remains authoritative); unknown and missing component
  assignments belong to membership. One misplaced module is one finding
  attributed to its declared component and descriptor.
- `required-module-files` requires a non-empty list of module-relative
  literal paths when enabled. Each missing or non-ordinary file is one
  finding with its intended workspace-relative path. Empty regular files
  satisfy the requirement. Files are inspected directly (not filtered by
  ignore or source selection rules); roles, languages and dependency scope
  selection have no effect. Root modules are included. The supplied
  `ArchitectureSources.inspectFile` port is optional for existing clients,
  but absence or failure when needed creates incomplete evidence, not debt
  or a successful count. The local adapter checks ordinary file entries
  without reading their contents.

Paths must be portable slash-separated names: no globs, absolute paths,
backslashes, template expressions, empty segments, traversal, or duplicate
entries. Dot is allowed only as the entire component root. Configured
invalid paths are rejected before measurement or ratchet mutation.
Neither metric is enabled by default. Initialise ratchets explicitly with
`laoban admin metrics ratchet --initial`; use `laoban admin architecture
--json` for structured findings.
