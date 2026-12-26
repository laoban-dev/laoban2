# @laoban/template

Pure compile-once, evaluate-many typed value templates, ported from the Haskell guard template language. No filesystem, global mutable registry or cache.

```typescript
import {compileValueTemplate} from '@laoban/template';
import {valueOrThrow} from '@laoban/errors';

const evaluate = valueOrThrow(compileValueTemplate('${language}'));
console.log(evaluate({language: 'typescript'})); // {value: 'typescript'}
console.log(evaluate({})); // {value: undefined}
```

A whole dollar-brace placeholder retains the native value, including null. Missing paths return undefined. Mixed templates stringify present values as JSON (strings remain strings); if any interpolation is missing the result is missing, and evaluation errors take precedence over missing values. Literal and unclosed markers retain their text.

Expressions support dotted paths, array indices, quoted keys, primitive string/number/boolean/null literals, parenthesized expressions, pipelines, and right-associative ternaries. Functions bind at compilation; only the chosen ternary branch evaluates, but both are validated. Functions accept quoted or bare primitive arguments. Built-ins: equals (strict primitive comparison, missing is distinct from null), default, defaultFrom, toUpperCase, toLowerCase, lastSegment, forwardSlashToDot, toPackage. Defaults recover absent/null values but not false/zero/empty strings. Native truthiness treats absent, null, false, zero and empty strings as false, containers as true.

A caller may supply a ReadonlyMap of TemplateFunction factories. Each binds arguments once and returns a BoundFunction that accepts the dictionary and incoming value. ErrorsOr carries diagnostics. Use compileTextTemplate for command, reference and directory rendering. It shares the same expression language but requires every interpolation to exist and be non-null, stringifies native values, and returns a string even for a whole placeholder. False, zero and empty strings remain valid values. Other Haskell recovery policies and alternate delimiters are deferred.

`pnpm --filter '@laoban/template' test` runs the ported typed-value, expression, function and guard-template regression cases.

## Collections and calculated variables

`map(template)` transforms an array in order. The nested template has access to
the enclosing dictionary plus local `item` and zero-based `index`. A whole
placeholder preserves the item's native type; mixed text produces strings.
Nested collection operations shadow these two local names without mutating their outer scope.
`filter(template)` retains the original array items in order when the nested
predicate returns true. It has the same `item`, `index`, enclosing dictionary,
function registry and diagnostic semantics as `map`. The predicate must return
a native boolean for every item; missing and non-boolean values are errors.
For example, `${modules|filter('${item.test|default(true)}')}` retains modules with
no test setting or with an explicit true setting.
`join(separator)` converts array elements to text using the same rules as
ordinary interpolation, then joins them; joining an empty array returns an empty
string. All three reject non-arrays and incorrect arguments. Missing mapped values
are errors, rather than silently dropped items. Nested templates use the same
function registry and propagate diagnostics.

The optional dictionary field `variables` defines named calculated values.
A real root property takes precedence, including false, zero and null.
Definitions can refer to other definitions in any order and to the current
dictionary. String definitions are value templates; non-string definitions
are native literals. A whole placeholder can produce an array or object, and
paths can navigate those calculated values.

For example, a dictionary (or selected configuration contribution) can contain:

```yaml
directories: [modules/alpha, modules/beta]
variables:
  paths: "${directories|map('./${item}')}"
  flags: "${paths|map('--filter ${item|shellArg}')|join(' ')}"
  command: "pnpm ${flags} -r run build"
```

Rendering `${command}` yields:

```sh
pnpm --filter "./modules/alpha" --filter "./modules/beta" -r run build
```

Definitions are evaluated only when referenced, so unused definitions are not
validated. Cycles return an error identifying the variable chain. Calculated
template sources bind once per top-level evaluation; their values are not
cached, so a reference inside a map or filter sees each item's own scope. There is no
global cache. Binding warnings are emitted once per compiled source within an
evaluation, and runtime warnings propagate per use.

Two generic helpers support safe command construction:
- `matches(pattern)` returns a boolean for a string matching a regular expression (false for non-strings).
- `shorterFrom(path)` compares the input string with another resolved string (including calculated variables), returning the shorter one and retaining the input on ties.
- `requireMatch(pattern)` validates a string against a regular expression,
  retaining its value or returning an error. It does not escape text.
- `shellArg()` wraps a conservative portable subset of strings in double
  quotes, rejecting unsupported characters (including shell expansion,
  command delimiters and control characters). It is not a general-purpose
  shell escaping algorithm. Callers can apply stricter domain validation,
  for example excluding glob syntax from literal package selectors.

Use the collection operations for other tools and generated strings too:
the template library has no pnpm-specific behaviour.

The `json` function encodes a native value as JSON text (including string quotes
and escapes). For instance, `{"name": ${moduleName|json}}` can be rendered
as valid JSON without hand-escaping the string. Missing input stays missing.
