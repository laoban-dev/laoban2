# @laoban/validate

Compose runtime validators for primitives, arrays, object shapes and dependent checks.

Validation returns structured errors rather than coercing untrusted data into TypeScript types.

## Composition

Use `mustBeString`, `mustBeNumber`, `mustBeArrayOf` and `mustBeObjectWithFields` for untrusted configuration. `combineValidators` combines independent checks; `validateMap` and `validateFlatMap` (and lazy counterparts) compose validation results without pretending that TypeScript annotations validate runtime input.

A raw `Validator` returns a list of error strings. The mapping combinators return `ErrorsOr`; consumers decide whether to collect diagnostics or use `valueOrThrow` at their boundary.

## Source and tests

**Public entry points:** [validator.ts](src/validator.ts), [validator.map.flatmap.ts](src/validator.map.flatmap.ts).

**Tests:** [validator.map.flatmap.test.ts](test/validator.map.flatmap.test.ts), [validator.test.ts](test/validator.test.ts), [edge cases](test/validator.edges.test.ts)

**Related:** [@laoban/errors](../errors/README.md).

## Standalone example

```typescript
import {mustBeString} from '@laoban/validate'

const validateName = mustBeString('customer.name')
const errors = validateName('Alice')
// errors is []
```

The context labels failures; a successful validation is an empty list. Compose field validators and dependent checks at the owning schema boundary. Debug mode is opt-in: pass both `debug: true` and a `debugLog(context, message, value)` callback. The library never writes to a console; the caller must avoid exposing sensitive input.

Ported from COBOL-TS `modules/utils/functional/validator`. Existing optional validators treat null/undefined as absent; optional object and dictionary validators retain the original falsy-value behaviour. Validation checks runtime values; callers must not mistake a successful annotation for a runtime check.
