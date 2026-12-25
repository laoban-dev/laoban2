# @laoban/errors

A lightweight TypeScript utility that provides an **ErrorsOr<T>** data type and helper functions for managing operations that can succeed with a value or fail with one or more errors.

Whether you’re familiar with functional “monad” patterns or new to them, this library offers:

* **Encapsulation** of successful values and error lists in a single type
* **Type-safe** unwrapping via `valueOrThrow` and `errorsOrThrow`
* **Defaulting** with `valueOrDefault` to avoid boilerplate checks
* **Mapping** and **flatMapping** (both sync and async) over values while preserving errors
* **Recovery** with fallback logic through `recover`
* **Partitioning** a record of named results into collected values and errors

---

## Quick orientation

**In this README:** [Installation](#installation) · [Principle Types](#principle-types) · [Working with `mapErrorsOr` & `flatMapErrorsOr`](#working-with-maperrorsor--flatmaperrorsor) · [Creating Errors](#creating-errors) · [Extracting Values & Errors](#extracting-values--errors) · [Mapping Helpers](#mapping-helpers) · [Recovery & Partitioning](#recovery--partitioning) · [Further Reading](#further-reading)

**Responsibility.** Compose computations that return either a value or accumulated human-readable error messages.

**Boundary.** `ErrorsOr` makes validation and transformation failures explicit; consuming callers decide when to throw.

**Public modules.** [error.monad.ts](src/error.monad.ts), [error.report.ts](src/error.report.ts).

**Tests.** [error.monad.test.mjs](test/error.monad.test.mjs)


## Installation

```bash
pnpm install --frozen-lockfile # from the Laoban workspace root
```

---

## Principle Types

These core types model either a successful result or a collection of errors:

```ts
/**
 * Represents either a successful value of type T or a set of errors.
 * @template T - The type of the successful value.
 */
export type ErrorsOr<T> = Errors | Value<T>;

/**
 * Wraps a successful value.
 * @template T - The type of the wrapped value.
 */
export type Warnings = { warnings?: string[] };
export type Value<T> = { value: T } & Warnings;

/**
 * Represents one or more error messages, with optional debugging metadata.
 */
export type Errors = Warnings & {
  /** The list of error messages. */
  errors: string[];
  /** Optional reference identifier for debugging. */
  reference?: string;
  /** Optional extra context or metadata. */
  extras?: any;
};
```

---

## Working with `mapErrorsOr` & `flatMapErrorsOr`

These helpers let you compose operations on the successful value while automatically propagating errors:

```ts
import {
  value,
  errors,
  mapErrorsOr,
  flatMapErrorsOr
} from '@laoban/errors';

// A synchronous 'square root' that errors on negative input
const safeSqrt = (n: number) =>
  n < 0
    ? errors(`Cannot sqrt negative number: ${n}`)
    : value(Math.sqrt(n));

// 1) Start with a positive
const start = value(16);

// 2) Apply sqrt
const afterSqrt = flatMapErrorsOr(start, safeSqrt);
// -> { value: 4 }

// 3) Then add 3
const final = mapErrorsOr(afterSqrt, (x) => x + 3);
// -> { value: 7 }

// If any step errored, the errors would bubble through unchanged
```

---

## Creating Errors

```ts
import { makeErrorFromException } from '@laoban/errors';

const err = makeErrorFromException('parseJson', new Error('invalid'));
// -> { errors: ['parseJson error invalid'] }
```

---

## Extracting Values & Errors

* `valueOrThrow(e: ErrorsOr<T>): T` — returns the value or throws a structured `ErrorsException`
* `errorsException(errors, reference?, extras?, warnings?)` — creates a tagged ordinary `Error` with diagnostic data
* `isErrorsException(e: unknown): e is ErrorsException` — recognises that tagged error at an exception boundary
* `errorsOrThrow(e: ErrorsOr<T>): string[]` — returns the errors array or throws if a value is present
* `valueOrDefault(e: ErrorsOr<T>, defaultVal: T): T` — returns the value or a default on errors/nullish

---

## Mapping Helpers

* `mapErrorsOr(e, fn)` — applies `fn` to the value, preserves errors
* `flatMapErrorsOr(e, fn)` — applies `fn` that returns `ErrorsOr<U>`, flattens
* `mapErrorsOrK(e, asyncFn)` — async version of `mapErrorsOr`
* `flatMapErrorsOrK(e, asyncFn)` — async version of `flatMapErrorsOr`

---

## Recovery & Partitioning

* `recover(e, fallbackFn)` — returns the value or a fallback based on errors
* `partitionNameAndErrorsOr(records)` — splits a `Record<string, ErrorsOr<T>>` into `{ values, errors, warnings? }`

---

## Further Reading

See the JSDoc comments in [error.monad.ts](src/error.monad.ts) for detailed API documentation.

## Error boundaries

Keep recoverable validation and domain failures in `ErrorsOr` until the caller decides how to present or recover from them. `valueOrThrow` is useful at an exception-based boundary, not as a replacement for composition within the library. Exception conversion can retain diagnostic details; the delivery layer must decide which details are safe to expose externally. Use `isErrorsException(error)` to recognise structured exceptions, not `instanceof ErrorsException`. The type is an ordinary `Error` with an `Errors` payload, not a class.

## Warnings

Both success and failure may carry optional `warnings: string[]`. Warnings never change the success/failure discriminator. Mapping preserves them; flat mapping prepends the earlier warnings to the subsequent result, even when it fails. Async variants use the same rules. Array flattening and record partitioning collect warnings in input order, including from failures; duplicates are retained. No warnings property is added when the aggregate is empty.

`valueOrThrow` includes warnings on a thrown `ErrorsException`, and `makeErrorFromException` preserves them. Raw-value unwrapping and recovery deliberately return a plain value, not an outcome; callers needing diagnostics must retain the original result.

See [warning regression and algebraic tests](test/warnings.test.mjs).
