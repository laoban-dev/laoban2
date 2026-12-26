# Quality metrics

Pure policy evaluation and ratchet maintenance over numeric measurements. No
filesystem, language, CLI, observation-store or architecture dependency.

A registered definition supplies the comparison direction, target and numeric
kind. Project settings supply enforcement and (for ratchets) baseline values.
Collectors return a family/policy map of `{values: {scope: number}, errors?: string[]}`;
errors mean acquisition was incomplete, even if some values are known.
`evaluateMetrics` produces per-scope decisions. Uninitialised ratchets,
unavailable measurements and missing baseline scopes cannot pass gates or
ratchets; a warning policy reports the problem without rejecting the invocation.
An absent/ignored metric does not acquire evidence. A `monitor` policy acquires
and publishes measurements without warning about deviations from its target;
missing or incomplete evidence produces a warning, never a failed enforcement.
Monitored values are not ratchet baselines.

`updateRatchets` is a pure all-or-nothing transformation with an explicit
change list. Initial fills missing baselines, tighten never relaxes, force
accepts complete current values and identifies regressions. All comparisons
are directional and per scope. The caller owns writing configuration and
publication. The architecture collector in @laoban/architecture supplies
the first registered family using the existing policy evaluator.
