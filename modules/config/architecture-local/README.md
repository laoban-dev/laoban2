# Local architecture acquisition

Adapter for the architecture source-reader port. Discovers workspace files
using Laoban's existing project walker and ignore rules, respects nested
workspace boundaries, and reads source text through the supplied file access
port. Language selection and architecture policy evaluation are not its
responsibility.


For the optional required-module-files policy, the same adapter inspects
literal workspace-relative paths directly, independent of walker exclusions.
A missing path, directory or final symlink entry does not satisfy the
ordinary-file requirement. Inspection failures are acquisition errors.
The adapter does not read the contents or load a language adapter for this
policy.
