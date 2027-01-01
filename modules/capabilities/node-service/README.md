# @laoban/node-service

Native Windows implementation of the technology-independent
`@laoban/service` port. Targets the bundled WinSW 2.12.x command and XML
contract. Obtain the trusted standalone WinSW executable yourself from
[the release](https://github.com/winsw/winsw/releases/tag/v2.12.0); this module
does not download it, install Node, elevate privileges or expose CLI commands.

Construct `createWinSwServiceManager({directory, wrapperExecutable, account})`
with absolute machine-local paths. Run mutation operations in an elevated
Windows terminal. Keep the deployment directory, the original wrapper,
application executable and configuration under administrator-controlled
permissions; never place the service executable/configuration in a directory
writable by the worker or an untrusted user. The default account is LocalService
rather than LocalSystem. NetworkService is also supported. Explicit LocalSystem
is available for the privileged manager service only; it is never inferred. Grant the chosen
account the necessary read/execute access and write access to its separate
cache, communication and logs; network shares must explicitly authorise that
identity. See the managed worker bootstrap for service-account provisioning and CLI composition.

Each service gets a dedicated `service-<lowercase-id>/service.exe` copy,
`service.xml` and a recorded definition. The XML selects append logging and
the configured startup/restart policy. WinSW writes service logs to the dedicated `logs` subdirectory; grant the
service account write access only there, not to the wrapper or configuration. Installation refuses to overwrite a
different or incomplete deployment; uninstall retains logs and the deployment
for inspection. Reinstalling the identical definition reuses the retained
wrapper. If the service is absent and the retained XML exactly matches an older
generated definition missing only its description, installation repairs that
XML before retrying registration. The same exact repair is allowed when an
owned service is registered but stopped, before start or uninstall; active
services and other modifications still fail closed. Archive the retained directory after uninstall before replacing the
definition or wrapper version. Do not put secrets into service arguments.

Windows SCM state (including start/stop pending) and the registered executable
path are queried through PowerShell/CIM. A same-named foreign service is not
managed. Install/start/stop/uninstall only report success after the expected
state is observed; uninstall requires a stopped service. Unknown states and
query failures are errors, not absence. Commands are issued as separate
arguments, never interpolated into a shell. A bounded monotonic wait is used
for confirmation. A timed-out stop never triggers another start or a forced
termination. Inspect status before retrying an ambiguous operation.

WinSW normally supports terminating a process when its signal timeout expires.
This adapter instead requires a graceful stop command with at least one
argument. WinSW uses its explicit start/stop command mode to wait for shutdown.
Both commands need the same working directory, an absolute Windows executable
path, and literal arguments (no percent expansions or control characters).
Recovery delay is expressed in whole seconds; the port's stop timeout is a
client-side deadline (default five minutes), not a forced termination setting.
See [WinSW v2 XML](https://winsw.github.io/v2/doc/xmlConfigFile/) and
[commands](https://winsw.github.io/v2/).

The automated tests use real deployment files and an injected fake Windows
host; native Windows smoke testing requires an elevated test machine,
a trusted installed WinSW 2.12 executable, and an application with a
working graceful-stop command. Verify install, stopped/running/pending
states, graceful drain including a long-running job, timeout behaviour,
restart and uninstall before production use.
