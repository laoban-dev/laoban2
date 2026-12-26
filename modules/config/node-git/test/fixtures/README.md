# Failed delivery regression corpus — 25 December 2026

Eight real failed deliveries, captured by Laoban in review archives 009(1),
012(4), 014(1), 020, 021, 025, 030 and 031. The JSON/GZip file contains the
**unmodified complete** embedded `.laoban/handover/change.patch` for each,
its SHA-256, and the paths, modes and blob identities of the affected files
(including rename sources) in each archived snapshot. The Git pack contains
those real blobs plus available historical preimages from the eight snapshots
and archive 032. Git pack deltas deduplicate repeated sources. No complete
repositories, local configuration, Git logs, logs of checks, or delivery
commit metadata are included. No network or external review archives are
needed to run the tests.

The snapshot trees use LF-normalised text, matching the repository policy
adopted after the investigation. The actual patch bytes are not normalised.
The Git pack contains available preimages, not a reconstruction of the complete
historical object database; missing-base errors are still possible. Tests
rebuild minimal repositories from these known blobs and invoke real Git.
Archive 009 is directly applicable after line-ending repair. Archive 031 has
20 exact postimages (including three already-existing additions), and originally exactly
one unresolved path after those are excluded: `modules/commands/patch/src/index.ts`.
None of the other seven has a proven whole-file postimage.

A second 031 test selects the same 20 exact sections and an actual new file
from that delivery, proving the remaining file can be applied and the other
20 are left unchanged. These are not hand-authored approximations of the
failed deliveries. Additional synthetic cases cover boundaries not present in
the corpus. The fixtures are test data only; no production code reads them.


## Structural conflict regression expectations

`successful-rebases-2026-12-25.json` records both the Git blob identity and
SHA-256 of **each changed file** in the actual later successful snapshots:
archive 030 (15 files from delivery 025) and archive 032 (10 files from delivery
031 after skipping 20 exact postimages). The expected bytes are independently
measured from those snapshots with LF text normalization, not from the
implementation under test. The tests apply the generated delta and compare
all changed paths and both digests against these recorded expectations.

`conflict-regression-blobs.pack` contains extra real historical preimages for
archive 021, recovered from the additional archived snapshots, and the touched
file blobs from 26 December archive 002. The latter's original patch is
byte-identical to delivery 030 (verified SHA-256); the
`repeated-delivery-2026-12-26.json` fixture contains the new snapshot's path
and blob identities, with the original patch referenced rather than duplicated.
These additions ensure the YAML disable/enable disagreement and the newer
worker/verification conflicts are tested as actual Git conflicts, not simply
missing base objects.
