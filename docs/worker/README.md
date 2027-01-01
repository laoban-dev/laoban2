# Windows environment workers

For ordinary installation, use the [one-line quick start](../worker-installation.md).
For diagnostic and Windows role access commands, see [troubleshooting](../worker-troubleshooting.md).
The worker and its independent manager run as Windows services without sign-in.
They reuse normal filesystem registration, heartbeat, Git cache, draining,
sessions and JCL evidence. No enrolment files or shared Laoban password.

For low-level commands, see [advanced administration](../worker-administration.md).
