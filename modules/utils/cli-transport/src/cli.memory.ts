import type {CliAction, CliArgumentValue, CliHelpGroup, CliOptionSettings, CliTypeclass} from './cli'
import {copyOptionDefault, validateCommandNames} from './cli'

/** A recording instance, not a parser. Tests supply already parsed values. */
export interface MemoryCommand {
    readonly name: string
    readonly aliases: readonly string[]
    description?: string
    hidden?: boolean
    rejectExcess?: boolean
    helpGroups?: readonly CliHelpGroup[]
    readonly helpAfter: string[]
    readonly children: MemoryCommand[]
    readonly arguments: {syntax: string; description?: string; defaultValue?: string}[]
    readonly options: {flags: string; description?: string; settings: CliOptionSettings}[]
    parsedOptions: Record<string, unknown>
    handler?: CliAction<readonly CliArgumentValue[], object>
}

export function memoryCommand(name: string, parsedOptions: Record<string, unknown> = {}): MemoryCommand {
    return {name, aliases: [], helpAfter: [], children: [], arguments: [], options: [], parsedOptions: {...parsedOptions}}
}

export const memoryCli: CliTypeclass<MemoryCommand> = {
    command(parent, name, aliases = [], hidden = false) {
        validateCommandNames(name, aliases, parent.children.flatMap(child => [child.name, ...child.aliases]))
        const child = {...memoryCommand(name), aliases: [...aliases], ...(hidden?{hidden:true}:{})}
        parent.children.push(child)
        return child
    },
    description(command, text) {command.description = text; return command},
    argument(command, syntax, description, defaultValue) {
        command.arguments.push({syntax, ...(description === undefined ? {} : {description}), ...(defaultValue === undefined ? {} : {defaultValue})}); return command
    },
    option(command, flags, description, settings = {}) {
        command.options.push({flags, ...(description === undefined ? {} : {description}), settings: {...settings, ...(settings.defaultValue === undefined ? {} : {defaultValue: copyOptionDefault(settings.defaultValue)!})}})
        return command
    },
    action<Args extends readonly CliArgumentValue[], Options extends object>(command: MemoryCommand, handler: CliAction<Args, Options>) {
        command.handler = (args, options) => handler(args as Args, options as Options)
        return command
    },
    helpGroups(command, groups) {command.helpGroups = groups; return command},
    helpAfter(command, text) {command.helpAfter.push(text); return command},
    rejectExcessArguments(command) {command.rejectExcess = true; return command},
    options<Options extends object>(command: MemoryCommand): Options {return command.parsedOptions as Options}
}

/** Tests exercise the actual registered handler; no argv parsing or inferred defaults. */
export async function invokeMemoryAction(command: MemoryCommand, args: readonly CliArgumentValue[] = [], options: Record<string, unknown> = {}): Promise<void> {
    if (!command.handler) throw new Error(`No action registered for ${command.name}`)
    command.parsedOptions = {...options}
    await command.handler(args, command.parsedOptions)
}
