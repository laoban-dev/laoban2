import {Command, CommanderError, Help} from 'commander'
import type {CliAction, CliArgumentValue, CliHelpGroup, CliTypeclass} from '@laoban/cli-transport'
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
    helpGroups(command, groups) {
        return command.configureHelp({...command.configureHelp(), formatHelp: (target, helper) =>
            target === command ? compactCommandHelp(target, {}, groups) : Help.prototype.formatHelp.call(helper, target, helper)})
    },
    helpAfter(command, text) {return command.addHelpText('after', text)},
    rejectExcessArguments(command) {return command.allowExcessArguments(false)},
    options<Options extends object>(command: Command): Options {return command.opts() as Options}
}

export interface HelpEntry {readonly term:string;readonly description:string}
export interface HelpSection {readonly title:string;readonly entries:readonly HelpEntry[]}
export interface RootHelpDetails {readonly sections?:readonly HelpSection[]}

/** Group the visible registered commands, retaining new commands not yet assigned a group. */
function commandSections(commands:readonly HelpEntry[],groups:readonly CliHelpGroup[]):HelpSection[]{
    const remaining=new Map(commands.map(entry=>[entry.term,entry]));
    const sections=groups.map(group=>({title:group.title,entries:group.commands.flatMap(name=>{
        const entry=remaining.get(name);
        remaining.delete(name);
        return entry?[entry]:[];
    })}));
    return [...sections,{title:'Commands',entries:[...remaining.values()]}];
}

function commandPath(command:Command):string {
    return command.parent?commandPath(command.parent)+' '+command.name():command.name();
}

/** Render the same registered commands and options, without duplicating their descriptions. */
function compactCommandHelp(command:Command,details:RootHelpDetails,groups:readonly CliHelpGroup[]=[]):string {
    const helper=command.createHelp();
    const commands=helper.visibleCommands(command).filter(child=>command.commands.includes(child))
        .map(child=>({term:child.name(),description:helper.subcommandDescription(child)}));
    const options=[...helper.visibleGlobalOptions(command),...helper.visibleOptions(command)]
        .map(option=>({term:helper.optionTerm(option),description:helper.optionDescription(option)}));
    const sections=[...(details.sections??[]),...commandSections(commands,groups),{title:'Options',entries:options}].filter(section=>section.entries.length);
    const width=Math.max(0,...sections.flatMap(section=>section.entries.map(entry=>entry.term.length)));
    const blocks=sections.map(section=>[section.title+':',...section.entries.map(entry=>'  '+entry.term.padEnd(width)+'  '+entry.description)].join('\n'));
    return ['Usage: '+commandPath(command)+' <command> [options]',...blocks].join('\n\n')+'\n';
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
    let bareGroupHelp=false;
    const groupHelpOutput:string[]=[];
    const root = new Command().name(definition.name).description(definition.description)
        .exitOverride().allowExcessArguments(false).configureHelp({showGlobalOptions: true})
        .configureOutput({...output, writeOut: text => {if(!compactHelpRequested)output.writeOut(text);},
            writeErr: text => {if(bareGroupHelp)groupHelpOutput.push(text);else output.writeErr(text);}});
    register(commanderCli, root);
    // Commander treats an omitted subcommand as error help. Only normalize
    // that case, not unknown commands/options or other parse failures.
    root.on('beforeAllHelp', (event:{error:boolean;command:Command})=>{
        if(event.error&&event.command.commands.length&&event.command.args.length===0)bareGroupHelp=true;
    });
    // Commander renders help synchronously. Replace only requested root stdout
    // help; nested help and diagnostic output retain native formatting.
    if(rootHelp) root.on('beforeHelp', (event: {error: boolean}) => {
        if(!event.error||bareGroupHelp) compactHelpRequested=true;
    });
    let code = 0;
    try {
        if (args.length === 0) root.outputHelp();
        else await root.parseAsync([...args], {from: 'user'});
    } catch (error) {
        if (!(error instanceof CommanderError)) throw error;
        code = error.exitCode;
        if(bareGroupHelp&&error.code==='commander.help'){
            code=0;
            if(!compactHelpRequested)output.writeOut(groupHelpOutput.join(''));
        }else if(bareGroupHelp)output.writeErr(groupHelpOutput.join(''));
    }
    if(compactHelpRequested) output.writeOut(compactCommandHelp(root,await rootHelp!()));
    return code;
}
