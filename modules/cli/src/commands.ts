import {registerCommand} from 'laoban-cli-transport';
import type {CliTypeclass} from 'laoban-cli-transport';
import type {Output, ExecutionContext} from 'laoban-observability';
import {observationSystems, runWithObservability} from './observability.js';
import type {GlobalOptions} from './observability.js';
import {zipCommand} from './zip-command.js';

export interface CommandServices {
    readonly cwd: () => string;
    readonly output: Output;
    readonly zip: (context: ExecutionContext, directory: string) => Promise<void>;
}
export function registerCommands<C>(cli: CliTypeclass<C>, root: C, services: CommandServices): void {
    for (const option of [
        {flags: '--metrics', description: 'Display metrics'},
        {flags: '--profile', description: 'Display profiling summary'},
        {flags: '--debug', description: 'Display debugging'},
        {flags: '--focus <systems>', description: 'Comma-separated observation systems (files, zip; default: all)'}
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
export const nativeCommandServices = (output: Output): CommandServices => ({cwd: () => process.cwd(), output, zip: zipCommand});
