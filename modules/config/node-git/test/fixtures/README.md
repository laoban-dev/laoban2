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
20 exact postimages (including three already-existing additions), and exactly
one unresolved path after those are excluded: `modules/commands/patch/src/index.ts`.
None of the other seven has a proven whole-file postimage.

A second 031 test selects the same 20 exact sections and an actual new file
from that delivery, proving the remaining file can be applied and the other
20 are left unchanged. These are not hand-authored approximations of the
failed deliveries. Additional synthetic cases cover boundaries not present in
the corpus. The fixtures are test data only; no production code reads them.
