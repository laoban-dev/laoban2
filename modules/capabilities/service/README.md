# @laoban/service

Technology-independent local service management port. Service definitions
describe an executable, separate arguments and working directory, optional
graceful stop command and timeout, automatic/manual startup and optional
failure recovery delay. They contain no Windows, systemd or wrapper details.

The adapter implements install, uninstall, start, stop and status, returning
`ErrorsOr`. Start and stop report success only after reaching the requested
state; stopping must support graceful completion and return an error on a
timeout rather than force-killing work. Status reports absence explicitly.
`restartService` composes stop then start, short-circuiting on failure and
retaining warnings. The caller owns policy (including when to restart or
update a service); the worker protocol and session evidence remain independent.

The [WinSW adapter](../node-service/README.md) implements this port on
Windows. This package does not depend on an adapter or provide CLI commands.
