import {lstat, stat, realpath, readdir, readFile, rename} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import type {Dirent, Stats} from 'node:fs';
import type {CanonicalPath, DirectoryEntry, EntryKind, InspectPath, ReadBinaryFile, ReadDirectoryEntries, ReadTextFile} from './index';

function kind(entry: Dirent | Stats): EntryKind {
    if (entry.isSymbolicLink()) return 'symlink';
    if (entry.isFile()) return 'file';
    if (entry.isDirectory()) return 'directory';
    return 'other';
}
export const readLocalDirectoryEntries: ReadDirectoryEntries = async directory =>
    (await readdir(directory, {withFileTypes: true}))
        .map((entry): DirectoryEntry => ({name: entry.name, kind: kind(entry)}))
        .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

export const readLocalTextFile: ReadTextFile = path => readFile(path, 'utf8');
export const readLocalBinaryFile: ReadBinaryFile = path => readFile(path);
export const inspectLocalPath: InspectPath = async path => {
    // ENOENT is the only expected missing-path result; permission/IO failures propagate.
    try { return kind(await lstat(path)); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
    }
};

// Explicit target inspection for workspace markers and configuration documents.
// The directory walker's entry inspection remains non-following.
export const canonicalLocalPath: CanonicalPath = realpath;
export const inspectLocalTarget: InspectPath = async path => {
    try { return kind(await stat(path)); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
    }
};

export type RenameFile=(from:string,to:string)=>Promise<void>;
const windowsRenameDelays=[25,50,100,200,400,400] as const;

/** Atomic rename may temporarily fail on Windows while another process is
 * opening, closing or replacing the file. Retry only sharing/access errors
 * there, with bounded backoff. Never remove the old destination as a fallback. */
export function createLocalRename(platform:string,attempt:RenameFile=rename,wait:(ms:number)=>Promise<void>=ms=>delay(ms)):RenameFile{
    return async(from,to)=>{
        for(let retry=0;;retry++){
            try{await attempt(from,to);return;}
            catch(e){
                const code=(e as NodeJS.ErrnoException|null)?.code;
                if(platform!=='win32'||(code!=='EPERM'&&code!=='EACCES'&&code!=='EBUSY')||retry>=windowsRenameDelays.length)throw e;
                await wait(windowsRenameDelays[retry]!);
            }
        }
    };
}
export const renameLocalFile=createLocalRename(process.platform);
