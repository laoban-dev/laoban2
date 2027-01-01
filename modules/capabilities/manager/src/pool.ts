export interface PoolShare {
    readonly name:string;
    readonly directory:string;
    readonly unc:string;
}
export interface PoolNetwork {
    ensureShare(share:PoolShare,owner:string):Promise<void>;
    inspectShare(share:PoolShare,owner:string):Promise<boolean>;
    removeShare(share:PoolShare,owner:string):Promise<void>;
    ensureFirewall(owner:string):Promise<void>;
    inspectFirewall(owner:string):Promise<boolean>;
    removeFirewall(owner:string):Promise<void>;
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
