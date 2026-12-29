/** Parsed positional values supported by the existing command families. */
export type CliArgumentValue = string | string[] | undefined
export type CliOptionDefault = string | boolean | readonly string[]
export interface CliOptionSettings {
    readonly required?: boolean
    /** Collect repeated single-value options in occurrence order. */
    readonly repeatable?: boolean
    readonly defaultValue?: CliOptionDefault
}

/** The framework passes only parsed arguments and local options, never its command object.
 * The author declares the types corresponding to their registered arguments/options. */
export type CliAction<Args extends readonly CliArgumentValue[], Options extends object> =
    (args: Args, options: Options) => void | Promise<void>

/** Display order for command help, using registered names and descriptions. */
export interface CliHelpGroup {
    readonly title: string
    readonly commands: readonly string[]
}

/** C is opaque to contributors. Registration is synchronous and modifies the supplied command;
 * only command() creates a child. Actions may be asynchronous.
 * Root creation, parsing, help, error display and process exit belong to the host. */
export interface CliTypeclass<C> {
    command(parent: C, name: string, aliases?: readonly string[], hidden?: boolean): C
    description(command: C, text: string): C
    argument(command: C, syntax: string, description?: string, defaultValue?: string): C
    option(command: C, flags: string, description?: string, settings?: CliOptionSettings): C
    action<Args extends readonly CliArgumentValue[], Options extends object>(command: C, handler: CliAction<Args, Options>): C
    helpGroups(command: C, groups: readonly CliHelpGroup[]): C
    helpAfter(command: C, text: string): C
    rejectExcessArguments(command: C): C
    options<Options extends object>(command: C): Options
}

/** Contributions register on, and return, the supplied root. Never replace it:
 * option readers and other contributions retain its identity. No application work at registration. */
export type CliContribution<C> = (root: C) => C

/** Ordered composition; the empty contribution is the identity. */
export function composeCommands<C>(...contributions: readonly CliContribution<C>[]): CliContribution<C> {
    return root => {
        for (const contribute of contributions)
            if (!Object.is(contribute(root), root))
                throw new Error('CLI contribution must preserve root identity')
        return root
    }
}

/** Command names and aliases share a sibling namespace. Fail before registering a duplicate. */
export function validateCommandNames(name: string, aliases: readonly string[], existing: readonly string[]): void {
    const seen = new Set(existing)
    for (const candidate of [name, ...aliases]) {
        if (!candidate || candidate.startsWith('-') || /[\s<>\[\]]/.test(candidate))
            throw new Error(`Invalid command name: ${candidate}; register positional arguments separately`)
        if (seen.has(candidate)) throw new Error(`Duplicate command name or alias: ${candidate}`)
        seen.add(candidate)
    }
}

/** Avoid sharing a mutable variadic default with the caller or another command. */
export function copyOptionDefault(value: CliOptionDefault | undefined): string | boolean | string[] | undefined {
    return typeof value === 'object' ? [...value] : value
}

/** Data description for a command; the action is the only application behaviour. */
export interface CommandDefinition<Args extends readonly CliArgumentValue[], Options extends object> {
    readonly name: string;
    readonly aliases?: readonly string[];
    readonly hidden?: boolean;
    readonly description: string;
    readonly arguments?: readonly {syntax: string; description?: string; defaultValue?: string}[];
    readonly options?: readonly {flags: string; description?: string; settings?: CliOptionSettings}[];
    readonly helpAfter?: string;
    readonly action: CliAction<Args, Options>;
}
export function registerCommand<C, Args extends readonly CliArgumentValue[], Options extends object>(
    cli: CliTypeclass<C>, parent: C, spec: CommandDefinition<Args, Options>
): C {
    const command = cli.command(parent, spec.name, spec.aliases, spec.hidden);
    cli.description(command, spec.description);
    cli.rejectExcessArguments(command);
    for (const arg of spec.arguments ?? []) cli.argument(command, arg.syntax, arg.description, arg.defaultValue);
    for (const option of spec.options ?? []) cli.option(command, option.flags, option.description, option.settings);
    if (spec.helpAfter !== undefined) cli.helpAfter(command, spec.helpAfter);
    cli.action(command, spec.action);
    return command;
}

/** Output channels at the CLI process boundary; raw script output is not decoded here. */
export interface LauncherOutput {
    readonly writeOut:(text:string)=>void;
    readonly writeErr:(text:string)=>void;
    readonly writeBytes:(bytes:Uint8Array)=>void|Promise<void>;
}
