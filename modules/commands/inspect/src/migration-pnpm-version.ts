/** Version policy is independent of the process adapter and never resolves a range. */
export const exactPnpmVersion=/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
export const pinnedPnpm=/^pnpm@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+sha(?:224|256|384|512)\.[0-9a-f]+)?$/;
export type PnpmVersionSource='explicit'|'existing-pin'|'installed';
export type DiscoverPnpmVersion=()=>Promise<string|undefined>;

export async function selectPnpmVersion(existing:string|undefined,explicit:string|undefined,discover?:DiscoverPnpmVersion):
    Promise<{manager:string;versionSource:PnpmVersionSource}>{
    if(explicit!==undefined&&!exactPnpmVersion.test(explicit))
        throw Error('--pnpm-version must be an exact version (e.g. 11.25.0)');
    if(existing!==undefined&&!/^(?:yarn|npm|pnpm)(?:@.+)?$/.test(existing))
        throw Error('Unsupported existing package manager');
    if(existing?.startsWith('pnpm@')&&!pinnedPnpm.test(existing))
        throw Error('Invalid existing pnpm pin; change it separately to an exact version before migrating');
    if(explicit!==undefined){
        if(existing?.startsWith('pnpm@')&&existing.split('+')[0]!=='pnpm@'+explicit)
            throw Error('Existing pnpm version differs; change it separately before migrating');
        return {manager:existing?.startsWith('pnpm@')?existing:'pnpm@'+explicit,versionSource:'explicit'};
    }
    if(existing&&pinnedPnpm.test(existing))return {manager:existing,versionSource:'existing-pin'};
    let installed:string|undefined;
    try{installed=await discover?.();}catch{/* Do not expose process output or environment in diagnostics. */}
    if(installed!==undefined&&exactPnpmVersion.test(installed))
        return {manager:'pnpm@'+installed,versionSource:'installed'};
    throw Error('Could not detect an exact installed pnpm version. Install pnpm or specify --pnpm-version with the exact pnpm version to use');
}
export const pnpmVersionSourceLabel=(source:PnpmVersionSource)=>({
    'explicit':'--pnpm-version','existing-pin':'existing package.json pin','installed':'locally installed pnpm'
})[source];
