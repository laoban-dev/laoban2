# YAML format adapter

Implements the configuration component's existing `StructuredFileFormat` port
using the YAML library. It preserves the strict decoding rules, serialisation
options and scoped field edits (including comments). It does not own document
selection, merge policy, file access or command orchestration.

The composition root registers the implementation:

```typescript
import {standardFileFormats} from '@laoban/config-discovery';
import {yamlFileFormat} from '@laoban/yaml-format';

const formats = standardFileFormats(yamlFileFormat);
```

The same registry serves acquisition, generation, scoped edits and
human-readable inspection of structured views.
