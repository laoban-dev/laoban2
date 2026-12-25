# @laoban/filesystem-local

Concrete Node filesystem adapter implementing the observations and rename contract
in `@laoban/filesystem`. Import native readers, inspectors and atomic text
replacement at the composition root and inject them into callers. The adapter
retains the Windows rename retry and ordinary-file checks. `nativePathOperations` supplies the host path syntax, and is also exposed through `localFileAccess.paths`.

```typescript
import {readLocalTextFile, inspectLocalPath} from '@laoban/filesystem-local'
```
