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

Expressions support dotted paths, array indices, quoted keys, primitive string/number/boolean/null literals, parenthesized expressions, pipelines, and right-associative ternaries. Functions bind at compilation; only the chosen ternary branch evaluates, but both are validated. Functions accept quoted or bare primitive arguments. Built-ins: default, defaultFrom, toUpperCase, toLowerCase, lastSegment, forwardSlashToDot, toPackage. Defaults recover absent/null values but not false/zero/empty strings. Native truthiness treats absent, null, false, zero and empty strings as false, containers as true.

A caller may supply a ReadonlyMap of TemplateFunction factories. Each binds arguments once and returns a BoundFunction that accepts the dictionary and incoming value. ErrorsOr carries diagnostics. Use compileTextTemplate for command, reference and directory rendering. It shares the same expression language but requires every interpolation to exist and be non-null, stringifies native values, and returns a string even for a whole placeholder. False, zero and empty strings remain valid values. Other Haskell recovery policies and alternate delimiters are deferred.

`pnpm --filter '@laoban/template' test` runs the ported typed-value, expression, function and guard-template regression cases.
