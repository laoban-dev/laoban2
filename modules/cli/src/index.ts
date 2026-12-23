#!/usr/bin/env node
import {createProjectZip} from 'laoban-zip';
import {gitProjectRoot, localFiles, zipWriter} from 'laoban-zip-io';
import {listProjectFiles} from 'laoban-directory-walker/local';

async function main(args: string[]): Promise<void> {
    if (!args.length) {
        console.log('Laoban 2 — TypeScript bootstrap');
        return;
    }
    if (args[0] === '--help' || args[0] === '-h' || (args[0] === 'zip' && args.length === 2 && args[1] === '--help')) {
        console.log('Usage: laoban zip [--directory <path>]\nArchive selected files in the enclosing Git working tree.');
        return;
    }
    const command = args[0];
    if (command !== 'zip') throw new Error('Unknown command: ' + command);
    const directory = args.length === 1 ? process.cwd() : args.length === 3 && args[1] === '--directory' ? args[2] : undefined;
    if (!directory) throw new Error('Usage: laoban zip [--directory <path>]');
    console.log(await createProjectZip(gitProjectRoot, localFiles(listProjectFiles), zipWriter(), directory));
}
// The executable boundary presents unexpected failures and returns a non-zero exit code.
main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
