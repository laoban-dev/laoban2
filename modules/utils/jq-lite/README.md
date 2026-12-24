# @laoban/jq-lite

A standalone, pure TypeScript subset of jq for JSON report extraction and object
transformation. No external executable or third-party runtime package is needed.
It depends only on Laoban's ErrorsOr and shared JSON record types. This phase does
not wire the utility into script execution or reporting.

## Use

```typescript
import { compileObjectQuery } from '@laoban/jq-lite';
import { valueOrThrow } from '@laoban/errors';

const extract = valueOrThrow(compileObjectQuery(`
  {workspace: {status: .workspace.success}} +
  (.modules | map({
    key: .name,
    value: {durationMs: .time, tests: {passed, failed}}
  }) | from_entries)
`));

const results = extract({
  workspace: {success: true},
  modules: [
    {name: "graph", time: 1200, passed: 42, failed: 0},
    {name: "cli", time: 75230, passed: 56, failed: 0}
  ]
});
```

The result is an ErrorsOr containing a structured object, not a string:

```json
{
  "workspace": {"status": true},
  "graph": {"durationMs": 1200, "tests": {"passed": 42, "failed": 0}},
  "cli": {"durationMs": 75230, "tests": {"passed": 56, "failed": 0}}
}
```

The parser is separate from evaluation. Compile once and reuse the resulting
pure function for any input. Inputs are ordinary JSON values, not arbitrary
JavaScript instances, getters, sparse arrays, cycles or non-finite numbers.
The utility never evaluates JavaScript, reads files, runs commands or mutates
the input. Returned values may share immutable-in-practice subtrees with input;
it does not make a deep defensive copy.

## Public contracts

- `compileQuery(source)` returns `ErrorsOr<JsonQuery>` where
  `JsonQuery = (input: JsonValue) => ErrorsOr<JsonValue>`. Exactly one output
  is required, including an explicit null if that is the result.
- `compileObjectQuery(source)` additionally requires an object. This is the
  right contract for keyed module/workspace measurements.
- `compileStreamQuery(source)` exposes jq's ordered zero-or-more-result
  semantics for clients that need them: `StreamQuery = (input: JsonValue) =>
  ErrorsOr<JsonValue[]>`. An empty stream is not null or an empty array value.
- `query`, `queryObject`, and `queryStream` compile and evaluate in one call.
- `parseQuery` returns a typed AST with syntax errors including source columns.
- `identityQuery`, `composeQueries`, `collectQuery`, `singleResult`, and
  `objectResult` compose/adapt compiled filters without reparsing.

For example `.modules[].name` can yield many values. `[.modules[].name]`
constructs exactly one array; `.modules | map({key:.name, value:.time}) |
from_entries` constructs exactly one dictionary. No implicit collection into an
array occurs when asking for a single result.

## Supported subset

| Feature | Example |
|---|---|
| Identity and JSON literals | `.`, `null`, `-2.5`, `true`, `"hello"` |
| Property paths | `.tests.total`, `."name with spaces"` |
| Dynamic property / array index | `.[.key]`, `.results[-1]` |
| Iteration over arrays/objects | `.results[]` |
| Pipe and comma streams | `.results[] \| .duration`, `1,2` |
| Array collection | `[.results[].duration]` |
| Object literals and shorthand | `{name, stats: {passed, failed}}` |
| Computed keys | `{(.name): .duration}` |
| Entry conversion | `to_entries`, `from_entries`, `with_entries(...)` |
| Collection transformation | `map(.duration)`, `map_values(.+1)` |
| Filter / default | `select(.failed > 0)`, `.warnings // []` |
| Data inspection | `type`, `length`, `keys`, `keys_unsorted`, `has("x")`, `values`, `empty` |
| Aggregation | `add`, `min`, `max` |
| Numeric operators | `+`, `-`, `*`, `/`, `%`, unary minus |
| Other operators | `+` concatenates strings/arrays or shallow-merges objects; `*` recursively merges objects; `-` subtracts array values; `/` splits strings |
| Comparison and logic | `== != < <= > >= and or not` |
| Comments | `# comment` to end of line |

As in jq, object field calculations involving arithmetic or comma streams
require parentheses, e.g. `{total: (.passed + .failed)}`. Field values and
computed keys see the original input. Multiple keys/values produce Cartesian
object alternatives; use `from_entries` to construct one dictionary from many
entries. Duplicate keys use the last value, and object addition is shallow and
right-biased. Object multiplication recursively merges object/object collisions,
replacing arrays and nulls on the right. Neither operator uses Laoban
configuration inheritance's different deep merge semantics.

Missing object properties and out-of-range array indices return null as in jq.
Only false and null are falsey (zero, empty strings, arrays and objects are
truthy). Unsupported type/operator combinations produce errors instead of JS
coercions; non-finite arithmetic is rejected. Prototype-like keys
(`__proto__`, `constructor`, etc.) are ordinary own JSON data, never inherited
members or prototype writes. Equality is structural and ignores key ordering.

## Compatibility and limits

This is **not the complete jq language**. Unsupported syntax or unknown
functions fail compilation, and unsupported overloads fail evaluation.
Slicing, optional access, variables, recursive descent, conditionals, update
operators, definitions, regexes, string interpolation and external IO are
intentionally not implemented. Numeric calculations use JS finite doubles;
very large integers are not exact. JavaScript's enumeration order for
integer-like object keys can differ from jq's original insertion order.
Queries evaluate finite streams eagerly; unlike streaming jq, an error can
fail a whole evaluation even if a downstream consumer would only have needed
the first value. Use it for bounded, trusted report queries, not as an
untrusted-program sandbox or a resource-limited execution environment.

Composition uses the existing ErrorsOr warning and failure combinators.
Pure successful stream filters obey identity and associativity (ordered list
bind); tests also verify failure propagation. Ordered side-effect diagnostics
from custom filters reflect traversal stages, so regrouping may reorder or
change the diagnostic list; the full warning/error envelope is not claimed to
be a Kleisli monad under structural equality. There are no warnings emitted by
the built-in successful filters.

## Tests

```powershell
pnpm --filter @laoban/jq-lite test
pnpm --filter @laoban/jq-lite run build
```

Tests include real report-shaped dictionary construction, dynamic keys,
entries round-trips, invalid syntax/types, prototype-shaped keys, and
exhaustive fixture-based algebraic checks. A differential suite compares
representative queries with native jq if it is already installed; otherwise
that one test is skipped, and all independent tests still run. Installing jq
is never required.
