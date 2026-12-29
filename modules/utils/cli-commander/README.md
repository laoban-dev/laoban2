# Commander CLI typeclass instance

`commanderCli` implements the [portable CLI typeclass](../cli-transport/README.md) for Commander's `Command`. It delegates parsing, help and option semantics to Commander and translates its action invocation to positional values plus local options. The action never receives a native command object; async failures are propagated to the host.

The executable calls `runCommander` to construct and parse the root command. Inject `commanderCli` into portable command contributions there. Do not import this package into a reusable command contribution. The package uses the Commander 14 dependency and has no application dependencies.

Tests exercise real Commander parsing, required options, aliases, variadic arguments and rejection propagation.

The Laoban executable selects this instance; reusable command registrations depend only on `cli-transport`. The concrete instance implements repeatable options, additional help and excess-argument policy using native Commander.

## Standalone example

```typescript
import {Command} from 'commander'
import {commanderCli} from '@laoban/cli-commander'

const root = new Command()
const hello = commanderCli.command(root, 'hello')
commanderCli.action(hello, () => {console.log('Hello')})
await root.parseAsync(['hello'], {from: 'user'})
```

Portable contributions use the same typeclass with no Commander import. Use `parseAsync` so action rejections reach the host.

Run source tests: `pnpm --filter '@laoban/cli-commander' test`.

`runCommander` takes a portable registration function, user argv and injected output/error sinks. It shows help for empty argv and actionless command groups with no subcommand, on stdout with exit status zero. Executable command groups retain their actions, and invalid syntax remains an error. It translates other native parser/help exits to a numeric status and propagates application errors. Grouped help uses registered visible command descriptions and the same compact renderer as Laoban root help. No Commander object escapes to the application command definitions.

`runNodeCli` connects the portable launcher output channels and arguments to the native process, and maps its outcome to the exit code. `localCwd` supplies the process working directory.
