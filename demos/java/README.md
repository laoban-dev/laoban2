# Java demo

Requires JDK 17+ and Maven. From the initialised directory:

```powershell
laoban update --dry-run
laoban update
laoban check --build
```

The template owns the module's pom.xml, which is absent until update. Java source and JUnit tests are ordinary
authored files, not generation targets. Maven resolves its own dependencies.
