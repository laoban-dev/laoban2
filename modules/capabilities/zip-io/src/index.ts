import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {basename, join, win32} from 'node:path';
import {lstat, readFile, readdir, realpath, mkdtemp, writeFile, link, rm} from 'node:fs/promises';
import {Zip, ZipDeflate, unzipSync} from 'fflate';
import type {ArchiveFile, ArchiveWriter, FileSource} from '@laoban/zip';

const run = promisify(execFile);
export async function gitProjectRoot(directory: string): Promise<string> {
    const {stdout} = await run('git', ['-C', directory, 'rev-parse', '--show-toplevel']);
    return realpath(stdout.replace(/\r?\n$/, ''));
}
/** Reject absolute, ambiguous and traversal member names on every host. */
export function memberParts(path: string): string[] {
    const parts = path.split('/');
    if (win32.isAbsolute(path) || path.includes('\\') || path.includes('\0') ||
        parts.some(part => !part || part === '.' || part === '..' || part.includes(':')))
        throw new Error('Unsafe archive member path: ' + path);
    return parts;
}
export function localFiles(enumerate: FileSource['listFiles']): FileSource {
    return {
        listFiles: enumerate,
        async readFileContent(root, relative) {
            const parts = memberParts(relative);
            let path = root;
            for (const part of parts.slice(0, -1)) {
                path = join(path, part);
                if (!(await lstat(path)).isDirectory()) throw new Error('Not an ordinary directory: ' + path);
            }
            path = join(path, parts.at(-1)!);
            const stat = await lstat(path);
            if (!stat.isFile()) throw new Error('Not an ordinary file: ' + path);
            return {bytes: await readFile(path), modifiedAt: stat.mtime};
        }
    };
}
export function archiveNamePrefix(root: string, now: Date): string {
    return 'review-' + basename(root) + '-' + now.toISOString().slice(0, 10) + '-';
}
export function nextArchiveName(prefix: string, names: readonly string[]): string {
    let max = 0n;
    for (const name of names) {
        if (!name.startsWith(prefix) || !name.endsWith('.zip')) continue;
        const digits = name.slice(prefix.length, -4);
        if (/^[0-9]+$/.test(digits)) {
            const n = BigInt(digits);
            if (n > max) max = n;
        }
    }
    return prefix + String(max + 1n).padStart(3, '0') + '.zip';
}
function zipTime(date: Date): Date {
    if (!Number.isFinite(date.getTime())) throw new Error('Invalid archive member modification time');
    // The ZIP DOS timestamp has a restricted year range and two-second resolution.
    if (date.getFullYear() < 1980) return new Date(1980, 0, 1);
    if (date.getFullYear() > 2099) return new Date(2099, 11, 31, 23, 59, 58);
    return date;
}
export function encodeArchive(files: readonly ArchiveFile[]): Promise<Buffer> {
    // Stream API avoids indexing file names through JavaScript object properties.
    const seen = new Set<string>();
    for (const file of files) {
        memberParts(file.path);
        if (seen.has(file.path)) throw new Error('Duplicate archive member: ' + file.path);
        seen.add(file.path);
    }
    // fflate writes conventional ZIP, not ZIP64; reject the entry-count overflow.
    if (files.length >= 65535) throw new Error('Too many archive members for a non-ZIP64 archive');
    if (files.reduce((n, f) => n + f.bytes.length, 0) > 0xf0000000)
        throw new Error('Archive exceeds the supported non-ZIP64 size');
    return new Promise((resolve, reject) => {
        const chunks: Uint8Array[] = [];
        const zip = new Zip((error, data, final) => {
            if (error) { reject(error); return; }
            chunks.push(data);
            if (final) resolve(Buffer.concat(chunks));
        });
        for (const file of files) {
            const entry = new ZipDeflate(file.path);
            entry.mtime = zipTime(file.modifiedAt);
            zip.add(entry);
            entry.push(file.bytes, true);
        }
        zip.end();
    });
}
export const zipWriter = (clock: () => Date = () => new Date()): ArchiveWriter => async (root, files) => {
    const bytes = await encodeArchive(files);
    const prefix = archiveNamePrefix(root, clock());
    const temporary = await mkdtemp(join(root, '.review-'));
    const path = join(temporary, 'archive.zip');
    try {
        await writeFile(path, bytes, {flag: 'wx'});
        // Publish complete bytes without replacing an existing archive (including on concurrent calls).
        for (;;) {
            const destination = join(root, nextArchiveName(prefix, await readdir(root)));
            try { await link(path, destination); return destination; }
            catch (error) {
                // Another writer may have claimed this number; retry only that expected conflict.
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            }
        }
    } finally {
        await rm(temporary, {recursive: true, force: true});
    }
};

/** Decode small trusted, file-only archives, rejecting unsafe paths, duplicates
 * and excessive declared expanded size before each extraction. No file writes.
 * Installation performs its own stronger portable-path preflight. */
export function decodeArchive(bytes:Uint8Array,maxExpandedBytes=64*1024*1024):ArchiveFile[]{
    if(bytes.length<22)throw Error('Invalid ZIP archive');
    const seen=new Map<string,number>();let total=0;
    const contents=unzipSync(bytes,{filter:info=>{
        memberParts(info.name);
        if(seen.has(info.name))throw Error('Duplicate archive member: '+info.name);
        if(info.name==='__proto__')throw Error('Unsupported archive member: '+info.name);
        if(!Number.isSafeInteger(info.originalSize)||info.originalSize<0||(total+=info.originalSize)>maxExpandedBytes)throw Error('Archive exceeds expanded size limit');
        seen.set(info.name,info.originalSize);return true;
    }});
    return [...seen].map(([path,size])=>{
        if(!Object.hasOwn(contents,path)||contents[path]!.length!==size)throw Error('Incomplete archive member: '+path);
        return {path,bytes:contents[path]!,modifiedAt:new Date(0)};
    });
}
