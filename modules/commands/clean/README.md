# Cleanup commands

Owns `clean` and `admin clean-empty`, including history retention and safe, scoped filesystem cleanup.

The command registrar accepts a narrow service interface and a CLI transport. Native adapters are assembled by the root CLI; tests can register this package directly, without importing the root application.

Both ordinary retention and --full discard .laoban/cache/ in the selected
workspace. The directory may be absent; its contents are never interpreted.
Dry-run previews cache removal and leaves the tree untouched. Existing
preflight and linked-path protections apply. Cache cleanup does not change the
session retention policy or touch a child workspace's cache. Both modes
preserve durable `.laoban/state/` (tasks, patch numbering and recovery receipts). Verification is unknown if cleanup
removes its supporting session evidence.

Run its tests with:

```sh
pnpm --filter @laoban/command-clean test
```


Retained cleanup explicitly bypasses the persistent session history snapshot.
This keeps retention based on actual evidence and prevents both a dry-run
and a real cleanup from creating or repopulating the cache while planning.
