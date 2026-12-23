#!/usr/bin/env node
import {runCommander} from 'laoban-cli-commander';
import {nativeCommandServices, registerCommands} from './commands.js';

const output = {writeOut: (text: string) => { process.stdout.write(text); }, writeErr: (text: string) => { process.stderr.write(text); }};
runCommander({name: 'laoban', description: 'Manage multi-module projects (Laoban 2)'}, (cli, root) =>
    registerCommands(cli, root, nativeCommandServices(output.writeOut)), process.argv.slice(2), output)
    .then(code => { process.exitCode = code; })
    .catch((error: unknown) => {
        output.writeErr((error instanceof Error ? error.message : String(error)) + '\n');
        process.exitCode = 1;
    });
