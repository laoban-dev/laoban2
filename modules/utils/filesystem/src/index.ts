/** Technology-independent filesystem observations. No selection policy. */
export type EntryKind = 'file' | 'directory' | 'symlink' | 'other';
export interface DirectoryEntry { readonly name: string; readonly kind: EntryKind }
export type ReadDirectoryEntries = (directory: string) => Promise<readonly DirectoryEntry[]>;
export type ReadTextFile = (file: string) => Promise<string>;
export type ReadBinaryFile = (file: string) => Promise<Uint8Array>;
export type InspectPath = (path: string) => Promise<EntryKind | undefined>;

export type CanonicalPath = (path: string) => Promise<string>;

/** Highest numbered item plus one, preserving the ZIP three-digit convention.
 * A caller supplies the suffix grammar; numbering never wraps at 999. */
export function nextSequenceNumber(prefix:string,names:readonly string[],suffix:RegExp):string{
    let max=0n;
    const pattern=new RegExp(suffix.source,suffix.flags.replace(/[gy]/g,''));
    for(const name of names){
        if(!name.startsWith(prefix))continue;
        const rest=name.slice(prefix.length),digits=/^[0-9]+/.exec(rest)?.[0];
        if(digits===undefined)continue;
        const tail=rest.slice(digits.length),match=pattern.exec(tail);
        if(match?.index!==0||match[0]!==tail)continue;
        const n=BigInt(digits);
        if(n>max)max=n;
    }
    return String(max+1n).padStart(3,'0');
}

export type RenameFile=(from:string,to:string)=>Promise<void>;
