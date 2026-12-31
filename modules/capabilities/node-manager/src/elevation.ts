/** Optional only for injected, non-native test adapters. Both Windows
 * composition boundaries supply the actual process-token check. */
export interface ElevationOptions {
    readonly administrator?:()=>Promise<boolean>;
    readonly report?:(message:string)=>void;
}
export const administratorRequired='This command requires administrator privileges. Run PowerShell as Administrator, then retry.';
export async function reportElevation(options:ElevationOptions):Promise<boolean>{
    if(!options.administrator)return true;
    options.report?.('Checking Windows administrator privileges');
    const elevated=await options.administrator().catch(error=>{
        options.report?.('Windows administrator privileges: unknown');
        throw Error('Could not determine Windows administrator privileges: '+String(error)+'. No changes were made.');
    });
    options.report?.('Windows administrator privileges: '+(elevated?'yes':'no'));
    return elevated;
}
export async function requireElevation(options:ElevationOptions):Promise<void>{
    if(!await reportElevation(options))throw Error(administratorRequired+' No changes were made.');
}
