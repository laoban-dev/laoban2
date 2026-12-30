import {join} from 'node:path';
import {validVersion} from '@laoban/manager';
import {readJson} from './files';

export interface PoolRelease {
    readonly laobanVersion:string;
    readonly managerVersion:string;
    readonly winSwSha256:string;
    /** Absent in legacy enrolments, which download WinSW 2.12.0. */
    readonly winSwVersion?:'2.15.0';
}
export interface PoolReleaseOverrides {
    readonly laobanVersion?:string;
    readonly managerVersion?:string;
    readonly winswSha256?:string;
}
// Publisher's SHA-256 for WinSW-x64.exe:
// https://github.com/winsw/winsw/releases/tag/v2.15.0
export const defaultWinSw={winSwVersion:'2.15.0',winSwSha256:'224bc2a25e9a7897cd465fa77e1e042d8fe317e48ab45c6f8ae1f15452f8f99a'} as const;

export function checkedPoolRelease(r:PoolRelease):PoolRelease{
    if(!validVersion(r.laobanVersion)||!validVersion(r.managerVersion)||!/^[a-fA-F0-9]{64}$/.test(r.winSwSha256)||
        (r.winSwVersion!==undefined&&(r.winSwVersion!==defaultWinSw.winSwVersion||r.winSwSha256.toLowerCase()!==defaultWinSw.winSwSha256)))
        throw Error('Expected exact versions for Laoban and manager and a supported WinSW release checksum');
    return {laobanVersion:r.laobanVersion,managerVersion:r.managerVersion,winSwSha256:r.winSwSha256.toLowerCase(),
        ...(r.winSwVersion?{winSwVersion:r.winSwVersion}:{})};
}
export const samePoolRelease=(a:PoolRelease,b:PoolRelease)=>JSON.stringify(checkedPoolRelease(a))===JSON.stringify(checkedPoolRelease(b));

/** Prefer a published stable Laoban 2 release supporting managed workers;
 * use its prerelease channels while there is no such stable release. */
export function publishedWorkerVersion(tags:unknown):string{
    if(tags&&typeof tags==='object'){
        const releases=tags as Record<string,unknown>;
        for(const tag of ['latest','next','rc','beta','alpha']){
            const version=releases[tag];
            if(validVersion(version)&&/^2\.(?:[4-9]|[1-9]\d+)\./.test(version))return version;
        }
    }
    throw Error('No published Laoban 2.4+ worker release found; publish the matching Laoban and worker-manager packages first');
}
async function registryWorkerVersion():Promise<string>{
    const response=await fetch('https://registry.npmjs.org/-/package/laoban/dist-tags',{signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw Error('Could not discover published Laoban releases (HTTP '+response.status+')');
    return publishedWorkerVersion(await response.json());
}
export async function nativeWorkerVersion():Promise<string>{
    // Published packages have their generated manifest alongside the compiled JS.
    // Source checkouts do not: resolve a published release rather than 0.0.0.
    const manifest=await readJson<{name:string;version:string}>(join(__dirname,'package.json'));
    return manifest?.name==='@laoban/node-manager'&&validVersion(manifest.version)&&manifest.version!=='0.0.0'?
        manifest.version:registryWorkerVersion();
}
export async function resolvePoolRelease(overrides:PoolReleaseOverrides,previous?:PoolRelease,version=nativeWorkerVersion):Promise<PoolRelease>{
    const laobanVersion=overrides.laobanVersion??previous?.laobanVersion??await version();
    const managerVersion=overrides.managerVersion??previous?.managerVersion??laobanVersion;
    // Explicit legacy checksums continue to select WinSW 2.12.0, as before.
    const winSw=overrides.winswSha256?.toLowerCase()===defaultWinSw.winSwSha256?defaultWinSw:overrides.winswSha256!==undefined&&overrides.winswSha256.toLowerCase()!==previous?.winSwSha256?{winSwSha256:overrides.winswSha256}:
        previous?{winSwSha256:previous.winSwSha256,...(previous.winSwVersion?{winSwVersion:previous.winSwVersion}:{})}:defaultWinSw;
    return checkedPoolRelease({laobanVersion,managerVersion,...winSw});
}
