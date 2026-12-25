# Local architecture acquisition

Adapter for the architecture source-reader port. Discovers workspace files
using Laoban's existing project walker and ignore rules, respects nested
workspace boundaries, and reads source text through the supplied file access
port. Language selection and architecture policy evaluation are not its
responsibility.
