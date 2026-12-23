import {registerCommand} from 'laoban-cli-transport';
import type {CliTypeclass} from 'laoban-cli-transport';
import type {Output, ExecutionContext} from 'laoban-observability';
import {observationSystems, runWithObservability} from './observability.js';
import type {GlobalOptions} from './observability.js';
import {discoverLocalProject} from 'laoban-module-discovery/local';
import {inspectModuleGraph} from './module-graph.js';
import type {ModuleGraphOptions} from './module-graph.js';
import {listModules} from './module-listing.js';
import type {ListingOptions, LoadProject} from './module-listing.js';
import {zipCommand} from './zip-command.js';

export interface CommandServices {
    readonly cwd: () => string;
    readonly output: Output;
    readonly error: Output;
    readonly loadProject: LoadProject;
    readonly zip: (context: ExecutionContext, directory: string) => Promise<void>;
}
export function registerCommands<C>(cli: CliTypeclass<C>, root: C, services: CommandServices): void {
    for (const option of [
        {flags: '--metrics', description: 'Display metrics'},
        {flags: '--profile', description: 'Display profiling summary'},
        {flags: '--debug', description: 'Display debugging'},
        {flags: '--focus <systems>', description: 'Comma-separated observation systems (' + Object.keys(observationSystems).join(', ') + '; default: all)'}
    ]) cli.option(root, option.flags, option.description);

    registerCommand(cli, root, {
        name: 'zip', description: 'Archive selected files in the enclosing Git working tree',
        options: [{flags: '--directory <path>', description: 'Directory within the Git working tree'}],
        action: async (_args: [], options: {directory?: string}) =>
            runWithObservability(cli.options<GlobalOptions>(root), services.output, context =>
                services.zip(context, options.directory ?? services.cwd()))
    });
    const admin = cli.command(root, 'admin');
    cli.description(admin, 'Inspect Laoban configuration and capabilities');
    const listingOptions = [
        {flags: '--directory <directory>', description: 'Start discovery in this directory (default: current directory)'},
        {flags: '-m, --module <pattern>', description: 'Select by logical module name (case-sensitive regex)'},
        {flags: '-c, --component <pattern>', description: 'Select by component name (case-sensitive regex)'},
        {flags: '--project <pattern>', description: 'Select by logical project name (case-sensitive regex)'},
        {flags: '--folder <pattern>', description: 'Select by workspace-relative module directory (case-sensitive regex, forward slashes)'},
        {flags: '--json', description: 'Emit JSON instead of a table'}
    ];
    for (const name of ['modules', 'components'] as const) registerCommand(cli, admin, {
        name, description: name === 'modules' ? "List the project's modules by component" : "List the project's components and module counts",
        options: listingOptions,
        action: async (_args: [], options: ListingOptions) =>
            runWithObservability(cli.options<GlobalOptions>(root), services.output, context =>
                listModules(context, services.error, services.loadProject, services.cwd, name, options))
    });
    registerCommand(cli, admin, {
        name: 'module-graph', description: 'Inspect module dependencies and cycles across the workspace',
        options: [...listingOptions, {flags: '--no-reduction', description: 'Keep redundant dependency edges for diagnostics (default: transitive reduction)'}],
        action: async (_args: [], options: ModuleGraphOptions) =>
            runWithObservability(cli.options<GlobalOptions>(root), services.output, context =>
                inspectModuleGraph(context, services.error, services.loadProject, services.cwd, options))
    });
    registerCommand(cli, admin, {
        name: 'systems', description: 'List available observation systems',
        action: async () => {
            // Validate global options consistently, even for this read-only command.
            await runWithObservability(cli.options<GlobalOptions>(root), services.output, async context => {
                for (const [name, description] of Object.entries(observationSystems))
                    context.output(name + ': ' + description + '\n');
            });
        }
    });
}
export const nativeCommandServices = (output: Output, error: Output): CommandServices => ({cwd: () => process.cwd(), output, error, zip: zipCommand, loadProject: discoverLocalProject});
