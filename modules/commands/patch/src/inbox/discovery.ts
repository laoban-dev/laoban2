import {reportOutcome} from '@laoban/command-support';
import type {StructuredFileFormats} from '@laoban/config-discovery';
import {parsePackage} from '../delivery/package';
import type {Package,Member} from '../delivery/package';
import type {Scope} from '../project-scope';
import {reason} from '../diagnostics';

export interface DiscoveryAccess {
    directory(root:string,path:string):string;
    read(path:string):Promise<Uint8Array>;
    list(directory:string,scanLimit:number):Promise<readonly string[]>;
}
export interface DiscoveryServices {
    readonly patchAccess:DiscoveryAccess;
    readonly formats:StructuredFileFormats;
    readonly cwd:()=>string;
    readonly hasDeliveryManifest:(file:string)=>Promise<boolean>;
    readonly decodeDelivery:(bytes:Uint8Array)=>readonly Member[];
}
async function packageAt(s:DiscoveryServices,path:string):Promise<Package|undefined>{
    const format=s.formats.get('yaml');if(!format)throw Error('No YAML format registered');
    return parsePackage(path,s.decodeDelivery(await s.patchAccess.read(path)),(file,b)=>reportOutcome(format.parse(file,b),()=>{}));
}
export type Discovered={readonly path:string;readonly pkg?:Package;readonly reason?:string};
export async function discover(s:DiscoveryServices,q:Pick<Scope,'incoming'|'scanLimit'>,o:{file?:string}):Promise<Discovered[]>{
    const a=s.patchAccess,paths=o.file?[a.directory(s.cwd(),o.file)]:await a.list(q.incoming,q.scanLimit);
    const found:Discovered[]=[];
    for(const path of paths){
        try{
            if(!o.file&&!await s.hasDeliveryManifest(path))continue;
            const pkg=await packageAt(s,path);
            if(pkg)found.push({path,pkg});else if(o.file)found.push({path,reason:'Not a delivery ZIP'});
        }catch(e){found.push({path,reason:reason(e)});}
    }
    return found;
}
