import {lstat, stat, realpath, readdir, readFile, open, unlink} from 'node:fs/promises';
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

/** Exclusive portable cooperative lock. Never steal a possibly active lock.
 * A killed process can leave a lock; time out with its path for manual repair. */
export async function withLocalFileLock<T>(path:string,work:()=>Promise<T>,timeoutMs=10000):Promise<T>{
    const deadline=Date.now()+timeoutMs;
    for(;;){
        let handle;
        try{handle=await open(path,'wx');}
        catch(e){
            if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;
            const kind=await inspectLocalPath(path);
            if(kind!=='file'&&kind!==undefined)
                throw Error('Not an ordinary lock file: '+path);
            if(Date.now()>=deadline)throw Error('Timed out waiting for lock: '+path);
            await new Promise(resolve=>setTimeout(resolve,15));
            continue;
        }
        try{return await work();}
        finally{try{await handle.close();}finally{await unlink(path);}}
    }
}
