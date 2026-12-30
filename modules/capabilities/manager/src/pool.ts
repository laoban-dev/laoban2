/** Machine-independent provisioning intent. Service credentials are distinct
 * per worker and role; the privileged manager also needs execution access. */
export interface PoolShare {
    readonly name:string;
    readonly directory:string;
    readonly unc:string;
}
export interface PoolAccount {
    readonly name:string;
    readonly password:string;
    readonly owner:string;
    readonly shares:readonly PoolShare[];
}
export interface PoolNetwork {
    ensureShare(share:PoolShare,owner:string):Promise<void>;
    inspectShare(share:PoolShare,owner:string):Promise<boolean>;
    removeShare(share:PoolShare,owner:string):Promise<void>;
    ensureFirewall(owner:string):Promise<void>;
    inspectFirewall(owner:string):Promise<boolean>;
    removeFirewall(owner:string):Promise<void>;
    ensureAccount(account:PoolAccount):Promise<void>;
    inspectAccount(account:PoolAccount):Promise<boolean>;
    disableAccount(account:PoolAccount):Promise<void>;
}
export interface PoolDefinition {
    readonly owner:string;
    readonly communication:PoolShare;
    readonly management:PoolShare;
}
export const shareSetupDescription=(share:PoolShare)=>'Create or verify encrypted SMB share '+share.unc+' -> '+share.directory+' (caching disabled)';
export const firewallSetupDescription='Create or verify inbound SMB firewall rule: TCP 445, Private profile, LocalSubnet only';
export async function preparePoolNetwork(network:PoolNetwork,pool:PoolDefinition,report:(message:string)=>void=()=>{}):Promise<void>{
    for(const share of [pool.communication,pool.management]){
        report(shareSetupDescription(share));
        await network.ensureShare(share,pool.owner);
    }
    report(firewallSetupDescription);
    await network.ensureFirewall(pool.owner);
}
export async function removePoolNetwork(network:PoolNetwork,pool:PoolDefinition):Promise<void>{
    for(const share of [pool.communication,pool.management])await network.removeShare(share,pool.owner);
    await network.removeFirewall(pool.owner);
}
export const poolAccount=(pool:PoolDefinition,credential:{name:string;password:string},manager:boolean):PoolAccount=>
    ({...credential,owner:pool.owner,shares:manager?[pool.communication,pool.management]:[pool.communication]});
