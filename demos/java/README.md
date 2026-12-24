# Java demo

Requires JDK 17+ and Maven. From the initialised directory:

```powershell
laoban update --dry-run
laoban update
laoban check --build
```

The template owns the module's pom.xml, which is absent until update. Java source and JUnit tests are ordinary
authored files, not generation targets. Maven resolves its own dependencies.


The shared common bundle also provides Git release orchestration. This
example does not configure a Maven deployment repository. To enable release,
supply the language hooks `preparePublish` (including a full verification
and packaging), `publishPackages` (deployment) and `cleanupRelease` in
a Java bundle; the common commit, push and tag scripts need no changes.
