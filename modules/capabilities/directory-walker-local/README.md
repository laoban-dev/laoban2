# @laoban/directory-walker-local

Local path adapter for `@laoban/directory-walker`. The walking and filtering
algorithms remain in the behaviour module. Select the native readers at the
composition root.

```typescript
import {createLocalWalker} from '@laoban/directory-walker-local'
import {readLocalDirectoryEntries, readLocalTextFile} from '@laoban/filesystem-local'
const {walkProjectFiles} = createLocalWalker(readLocalDirectoryEntries, readLocalTextFile)
```
