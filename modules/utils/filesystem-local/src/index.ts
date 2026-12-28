import {lstat, stat, realpath, readdir, readFile, rename, open, rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {dirname,join,relative,resolve,isAbsolute,sep,basename,normalize,extname,win32} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {Dirent, Stats} from 'node:fs';
import type {CanonicalPath, DirectoryEntry, EntryKind, InspectPath, InspectFileRevision, PathOperations, ReadBinaryFile, ReadDirectoryEntries, ReadTextFile, RenameFile} from '@laoban/filesystem';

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

/** Include identity and change time as well as size and modification time.
 * A same-name replacement or same-size rewrite is not the same revision. */
export const inspectLocalFileRevision:InspectFileRevision=async path=>{
    try{
        const entry=await lstat(path,{bigint:true});
        return entry.isFile()?[entry.dev,entry.ino,entry.birthtimeNs,entry.ctimeNs,entry.mtimeNs,entry.size].join(':'):undefined;
    }catch(error){
        if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;
        throw error;
    }
};

// Explicit target inspection for workspace markers and configuration documents.
// The directory walker's entry inspection remains non-following.
export const canonicalLocalPath: CanonicalPath = realpath;
export const localPathIdentity=(path:string):string=>process.platform==='win32'?path.toLowerCase():path;
export const nativePathOperations:PathOperations = {dirname,join,relative,resolve,isAbsolute,sep,basename,normalize,extname,windowsIsAbsolute:win32.isAbsolute};
export const inspectLocalTarget: InspectPath = async path => {
    try { return kind(await stat(path)); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
    }
};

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

/** Replace a verified ordinary text file atomically within its own directory.
 * No fallback deletes the destination; Windows sharing errors use the normal retry. */
/** Create generated evidence exclusively; never follow or replace a link. */
export async function createLocalTextFile(path:string,text:string):Promise<void>{
    const handle=await open(path,'wx');
    try{await handle.writeFile(text,'utf8');}finally{await handle.close();}
}

export async function replaceLocalTextFile(path:string,text:string):Promise<void>{
    const original=await lstat(path);
    if(!original.isFile())throw Error('Not an ordinary file: '+path);
    const temp=join(dirname(path),'.laoban-rewrite-'+randomUUID()+'.tmp');
    const handle=await open(temp,'wx',original.mode);
    try{
        try{await handle.writeFile(text,'utf8');}finally{await handle.close();}
        await renameLocalFile(temp,path);
    }finally{await rm(temp,{force:true});}
}

/** Existing configuration file-access binding, using the native observations. */
export const localFileAccess = {
    paths:nativePathOperations, canonicalPath: canonicalLocalPath, pathIdentity: localPathIdentity, inspect: inspectLocalTarget, inspectEntry: inspectLocalPath, readBytes: readLocalBinaryFile, readDirectoryEntries: readLocalDirectoryEntries
};
