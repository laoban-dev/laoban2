import {Command, CommanderError} from 'commander'
import type {CliAction, CliArgumentValue, CliTypeclass} from '@laoban/cli-transport'
import {copyOptionDefault, validateCommandNames} from '@laoban/cli-transport'

/** The sole translation from Commander's registration/action convention to our CLI port. */
export const commanderCli: CliTypeclass<Command> = {
    command(parent, name, aliases = [], hidden = false) {
        validateCommandNames(name, aliases, parent.commands.flatMap(child => [child.name(), ...child.aliases()]))
        return parent.command(name,{hidden:hidden||name==='*'}).aliases([...aliases])
    },
    description(command, text) {return command.description(text)},
    argument(command, syntax, description, defaultValue) {return command.argument(syntax, description, defaultValue)},
    option(command, flags, description, settings = {}) {
        const value = copyOptionDefault(settings.defaultValue)
        if (settings.repeatable) {
            if (value !== undefined && !Array.isArray(value)) throw new Error('Repeatable option default must be an array')
            const collect = (next: string, previous: string[]) => [...previous, next]
            return settings.required ? command.requiredOption(flags, description ?? '', collect, value ?? []) : command.option(flags, description ?? '', collect, value ?? [])
        }
        return settings.required ? command.requiredOption(flags, description, value) : command.option(flags, description, value)
    },
    action<Args extends readonly CliArgumentValue[], Options extends object>(command: Command, handler: CliAction<Args, Options>) {
        // Commander supplies positional arguments, local options, then the native Command.
        // The application handler receives no native object. Returning the promise preserves parseAsync failures.
        return command.action((...values: unknown[]) => handler(values.slice(0, -2) as unknown as Args, values[values.length - 2] as Options))
    },
    helpAfter(command, text) {return command.addHelpText('after', text)},
    rejectExcessArguments(command) {return command.allowExcessArguments(false)},
    options<Options extends object>(command: Command): Options {return command.opts() as Options}
}

export interface HelpEntry {readonly term:string;readonly description:string}
export interface HelpSection {readonly title:string;readonly entries:readonly HelpEntry[]}
export interface RootHelpDetails {readonly heading?:string;readonly sections?:readonly HelpSection[]}

/** Render the same registered commands and options, without duplicating their descriptions. */
function compactRootHelp(root:Command,details:RootHelpDetails):string {
    const helper=root.createHelp();
    const commands=helper.visibleCommands(root).filter(command=>root.commands.includes(command))
        .map(command=>({term:command.name(),description:helper.subcommandDescription(command)}));
    const options=helper.visibleOptions(root).map(option=>({term:helper.optionTerm(option),description:helper.optionDescription(option)}));
    const sections=[...(details.sections??[]),{title:'Commands',entries:commands},{title:'Options',entries:options}].filter(section=>section.entries.length);
    const width=Math.max(0,...sections.flatMap(section=>section.entries.map(entry=>entry.term.length)));
    const blocks=sections.map(section=>[section.title+':',...section.entries.map(entry=>'  '+entry.term.padEnd(width)+'  '+entry.description)].join('\n'));
    return [details.heading??root.description(),'Usage: '+root.name()+' <command> [options]',...blocks].join('\n\n')+'\n';
}

/** Executable boundary: only this adapter constructs, configures and parses Commander. */
export async function runCommander(
    definition: {name: string; description: string},
    register: <C>(cli: CliTypeclass<C>, root: C) => void,
    args: readonly string[],
    output: {writeOut: (text: string) => void; writeErr: (text: string) => void},
    rootHelp?: () => Promise<RootHelpDetails>
): Promise<number> {
    let compactHelpRequested=false;
    const root = new Command().name(definition.name).description(definition.description)
        .exitOverride().allowExcessArguments(false).configureHelp({showGlobalOptions: true})
        .configureOutput({...output, writeOut: text => {if(!compactHelpRequested)output.writeOut(text);}});
    register(commanderCli, root);
    // Commander renders help synchronously. Replace only requested root stdout
    // help; nested help and diagnostic output retain native formatting.
    if(rootHelp) root.on('beforeHelp', (event: {error: boolean}) => {
        if(!event.error) compactHelpRequested=true;
    });
    let code = 0;
    try {
        if (args.length === 0) root.outputHelp();
        else await root.parseAsync([...args], {from: 'user'});
    } catch (error) {
        if (!(error instanceof CommanderError)) throw error;
        code = error.exitCode;
    }
    if(compactHelpRequested) output.writeOut(compactRootHelp(root,await rootHelp!()));
    return code;
}
