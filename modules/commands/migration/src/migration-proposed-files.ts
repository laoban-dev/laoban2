import type {LocalFileAccess} from '@laoban/config-discovery';
import type {MigrationPaths} from './migration-inventory';

const parentOf=(path:string)=>path.includes('/')?path.slice(0,path.lastIndexOf('/')):'.';
/** Present the proposed metadata to the actual V2 loader without creating
 * even a directory. All modules/templates and other files remain native. */
export function proposedProjectFiles(files:LocalFileAccess,paths:MigrationPaths,root:string,plan:readonly {readonly path:string;readonly bytes:Uint8Array}[],removed:ReadonlySet<string>=new Set()):LocalFileAccess{
    const key=(path:string)=>paths.relative(root,path).split(paths.sep).join('/');
    const proposed=new Map(plan.map(p=>[p.path,p.bytes]));
    const directories=new Set<string>();
    for(const file of proposed.keys())for(let parent=parentOf(file);parent!=='.';parent=parentOf(parent))directories.add(parent);
    const absent=(path:string)=>removed.has(key(path));
    const virtualKind=(path:string)=>proposed.has(key(path))?'file' as const:directories.has(key(path))?'directory' as const:undefined;
    return {
        paths:files.paths,
        canonicalPath:async path=>{if(absent(path))throw Error('Proposed removal: '+path);return virtualKind(path)?paths.resolve(path):files.canonicalPath(path);},
        pathIdentity:files.pathIdentity,
        readBytes:async path=>{if(absent(path))throw Error('Proposed removal: '+path);return proposed.get(key(path))??files.readBytes(path);},
        inspect:async path=>absent(path)?undefined:virtualKind(path)??files.inspect(path),
        inspectEntry:async path=>absent(path)?undefined:virtualKind(path)??(files.inspectEntry??files.inspect)(path),
        readDirectoryEntries:async path=>{
            const existing=await files.inspect(path)==='directory'?await files.readDirectoryEntries!(path):[];
            if(absent(path))throw Error('Proposed removal: '+path);
            const entries=new Map(existing.filter(e=>!absent(paths.join(path,e.name))).map(e=>[e.name,e]));
            const dir=key(path)||'.';
            for(const child of directories)if(parentOf(child)===dir)entries.set(child.split('/').at(-1)!,{name:child.split('/').at(-1)!,kind:'directory'});
            for(const child of proposed.keys())if(parentOf(child)===dir)entries.set(child.split('/').at(-1)!,{name:child.split('/').at(-1)!,kind:'file'});
            return [...entries.values()];
        }
    };
}
