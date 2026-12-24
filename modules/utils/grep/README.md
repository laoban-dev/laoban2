# @laoban/grep

A pure line-oriented report extraction utility. It has no process or file dependencies. Compile a declarative specification once with `compileGrep`, then apply the resulting function to text. Both stages return `ErrorsOr`.

```typescript
import {compileGrep} from '@laoban/grep';

const query = compileGrep({
    status: {pattern: '^error', operation: 'none'},
    'metrics.errors': {pattern: '^error', operation: 'count'},
    'profile.durationMs': {pattern: '^Time: ([0-9.]+)s$', operation: 'single',
        group: 1, type: 'number', scale: 1000}
});
```

- `lines`: matching full lines, in input order; optional capture group.
- `count`: matching line count (not number of occurrences within lines).
- `none` / `exists`: boolean absence/presence of a matching line.
- `single`: exactly one matching line, optionally a numbered capture group.
- `type: number` on `single` performs strict finite numeric conversion; `scale` optionally multiplies the value.

Patterns are JavaScript regular expressions evaluated independently for each line, with CRLF, LF and CR line boundaries. Output paths separated by dots construct nested JSON objects. Conflicting paths and prototype names are rejected. Missing or ambiguous single matches, missing captures and invalid numeric conversions are errors, never silent zeros. Empty counts and line lists are valid. Queries have no shared mutable state.

```sh
pnpm --filter @laoban/grep test
```
