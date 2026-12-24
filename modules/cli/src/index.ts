#!/usr/bin/env node
import {ErrorsException} from 'laoban-errors';
import {runCommander} from 'laoban-cli-commander';
import {nativeCommandServices, registerCommands} from './commands.js';

const output = {writeOut: (text: string) => { process.stdout.write(text); }, writeErr: (text: string) => { process.stderr.write(text); }};
runCommander({name: 'laoban', description: 'Manage multi-module projects (Laoban 2)'}, (cli, root) =>
    registerCommands(cli, root, nativeCommandServices(output.writeOut, output.writeErr, bytes=>new Promise<void>((resolve,reject)=>process.stdout.write(bytes,e=>e?reject(e):resolve())))), process.argv.slice(2), output)
    .then(code => { process.exitCode = code; })
    .catch((error: unknown) => {
        if (error instanceof ErrorsException) {
            for (const problem of error.errors) output.writeErr('Error: ' + problem + '\n');
        } else output.writeErr((error instanceof Error ? error.message : String(error)) + '\n');
        process.exitCode = 1;
    });
