# Architecture policies

Pure, language-independent evaluation of component contracts, module roles,
dependency facts and source facts. `acquireAndCheckArchitecture` coordinates
injected acquisition without importing a filesystem or language parser.
`evaluateArchitecture` evaluates acquired facts and returns structured violations
and justified exceptions.

The language adapter contract is `LanguageAcquirer`. Its dependency function
can use authored module metadata or read a workspace-relative manifest through
the injected reader. The source functions select and analyse language-specific
source files. Unsupported or failed acquisition is a finding, not a zero result.
Register adapters at the application composition root; do not add language
branches to the policy evaluator.

See the workspace README for opt-in settings, role directions and exceptions.
