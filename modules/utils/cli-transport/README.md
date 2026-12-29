# CLI transport — command typeclass

A framework-independent registration contract for command contributions. `CliTypeclass<C>` treats the command representation `C` as opaque. A contribution is a function `C => C`, curried with the typeclass and the services it needs. `composeCommands` composes contributions in order; an empty composition is identity. Every contribution returns the exact root it receives; root replacement is rejected to preserve option readers and subsequent registrations.

The package has no runtime dependencies. It supplies the `memoryCli` recording instance for inspecting registration and exercising the actual handlers with already parsed arguments and options. It is deliberately not a command-line parser.

The concrete [Commander instance](../cli-commander/README.md) lives separately. Do not add Commander imports, native command objects, terminal I/O or application-specific services here.

Repeatable options, supplementary help and excess-argument rejection preserve existing CLI syntax; the recording instance records these policies without parsing.

Use `cli.helpGroups(command, groups)` to arrange a parent command's help into
named sections. Each section names its registered children in display order;
it does not register commands or change their invocation paths. Hidden commands
remain hidden and visible unassigned commands remain discoverable.

## Option normalisation

`optionalValue` converts supplied values, `defaultedValue` supplies an absence-only default, and `normaliseOptions<Raw, Result>` composes field projections into a typed request, omitting undefined results. These are pure transport-independent functions, not validators. Keep domain defaults and contextual validation with the command or application.

## Standalone example

```typescript
import {memoryCli, memoryCommand, invokeMemoryAction} from '@laoban/cli-transport'

const root = memoryCommand('demo')
const hello = memoryCli.command(root, 'hello')
const messages: string[] = []
memoryCli.action(hello, () => {messages.push('Hello')})
await invokeMemoryAction(hello)
// messages is ["Hello"]
```

The recording instance exercises registration and handlers, not option parsing. Test parsing against the actual selected adapter as well.

Run source tests: `pnpm --filter '@laoban/cli-transport' test`.

## Declarative commands

Describe the name, aliases, description, arguments, options and action in a plain object. `registerCommand` builds the selected adapter's representation and rejects excess positional arguments by default.

```typescript
import {registerCommand} from '@laoban/cli-transport';

const hello = registerCommand(cli, root, {
    name: 'hello',
    description: 'Greet a person',
    options: [{flags: '--name <name>', description: 'Person to greet', settings: {required: true}}],
    action: async (_args: [], options: {name: string}) => {
        output('Hello ' + options.name + '\n');
    }
});
```

A contribution reads global options from its opaque root via `cli.options(root)`; its action receives only positional values and local options. Use `composeCommands` for ordered contributions and `cli.command` to introduce parent groups. The definitions are TypeScript data, not JSON configuration: actions close over injected application services.
