# @laoban/records

## Example

Transform record values while retaining their keys:

```ts
import {mapRecord} from '@laoban/records'

const totals = mapRecord({a: 2, b: 3}, value => value * 10)
console.log(totals) // {a: 20, b: 30}
```

## Quick orientation

**Responsibility.** Manipulate ordinary object maps, nested configuration paths and record transformations.

**Boundary.** These are JavaScript objects, not physical byte records or leased COBOL cursors.

**Public modules.** [combine.ts](src/combine.ts), [path.ts](src/path.ts), [record.utils.ts](src/record.utils.ts), [map.record.ts](src/map.record.ts).

**Tests.** [combine.test.mjs](test/combine.test.mjs), [map.record.test.mjs](test/map.record.test.mjs), [path.test.mjs](test/path.test.mjs) (+1 more)


## Purpose

Helpers for generic JavaScript record/object data, distinct from the **physical byte records** managed by the original COBOL-TS cursor-record package. This package includes property-path traversal, mapping, key/value types, object inversion and deep-combination utilities.

## Public API and responsibilities

- `NameAnd<T>` and `Env` describe string-keyed maps. `invertObject` reverses name/value associations, with input values permitted to be strings or arrays of strings.
- `mapRecord` maps entries of a record; see [`src/map.record.ts`](src/map.record.ts) for the callback contract and return type.
- `pathToValue` follows a dotted path through an existing object, while `getAllConfigPaths` enumerates nested configuration paths. They are general object utilities, not COBOL field-position compilers.
- `deepCombineObjects` and `deepCombineTwoObject` merge object structures. The latter accepts `DeepCombineOptions`; consult [`src/combine.ts`](src/combine.ts) before depending on array replacement or conflict behaviour.

## Usage and boundaries

Use these helpers when transforming configuration or ordinary object graphs. They neither acquire physical records nor establish borrowed projection lifetimes. The public entry points are re-exported from [`src/index.ts`](src/index.ts), which points to `combine`, `path`, `record.utils` and `map.record`.

## Choosing a path representation

`pathToValue` and `getAllConfigPaths` operate on configuration object paths; they are not native filesystem path validators. Do not assume a merged configuration has passed the owning application's schema or access policy.
