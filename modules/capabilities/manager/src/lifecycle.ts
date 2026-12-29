import {valueOrThrow} from '@laoban/errors';
import type {ServiceManager} from '@laoban/service';
import type {ManagerRequest} from './protocol';
export interface PendingUpdate {readonly previous:string;readonly target:string;readonly wasRunning:boolean;readonly phase?:'rollback-restored'}
export interface ManagerState {readonly version:string;readonly desiredRunning:boolean;readonly pending?:PendingUpdate}
export interface LifecyclePorts {
    readonly services:ServiceManager;
    readonly serviceId:string;
    readState():Promise<ManagerState>;
    saveState(state:ManagerState):Promise<void>;
    stage(version:string):Promise<void>;
    launchIdentity():Promise<string|undefined>;
    ready(version:string,previous?:string):Promise<void>;
}
const clean=(version:string,desiredRunning:boolean):ManagerState=>({version,desiredRunning});
const msg=(e:unknown)=>e instanceof Error?e.message:String(e);
export function lifecycle(p:LifecyclePorts){
    const status=async()=>valueOrThrow(await p.services.status(p.serviceId));
    const stop=async()=>valueOrThrow(await p.services.stop(p.serviceId));
    const start=async(version:string)=>{
        const previous=await status()==='stopped'?await p.launchIdentity():undefined;
        valueOrThrow(await p.services.start(p.serviceId));
        await p.ready(version,previous);
    };
    async function rollback(state:ManagerState):Promise<void>{
        const pending=state.pending;
        if(!pending)return;
        // A service stop must be confirmed before changing the pointer.
        // Leave the transaction intact if rollback cannot complete.
        if(pending.phase!=='rollback-restored'){
            if(await status()!=='stopped')await stop();
            await p.saveState({...state,version:pending.previous,desiredRunning:false,pending:{...pending,phase:'rollback-restored'}});
        }
        // If the old release was already restored but readiness could not be
        // proved, retry validation rather than draining it again.
        if(pending.wasRunning)await start(pending.previous);
        else if(await status()!=='stopped')await stop();
        await p.saveState(clean(pending.previous,pending.wasRunning));
    }
    async function update(version:string,state:ManagerState):Promise<string>{
        if(version===state.version){
            if(state.desiredRunning)await start(version);
            else if(await status()!=='stopped')await stop();
            return 'Already at '+version+(state.desiredRunning?' (worker verified)':' (worker stopped)');
        }
        await p.stage(version);
        const initial=await status();
        if(initial!=='stopped'&&initial!=='running')throw Error('Cannot update service in state '+initial);
        const pending={previous:state.version,target:version,wasRunning:state.desiredRunning};
        const transaction={...state,desiredRunning:false,pending};
        await p.saveState(transaction);
        try{
            if(initial==='running')await stop();
            await p.saveState({...transaction,version});
            if(pending.wasRunning)await start(version);
            await p.saveState(clean(version,pending.wasRunning));
            return 'Updated to '+version+(pending.wasRunning?'':' (worker remains stopped; startup not verified)');
        }catch(e){
            try{await rollback(await p.readState());}
            catch(r){throw Error('Update failed: '+msg(e)+'; rollback incomplete: '+msg(r));}
            throw Error('Update failed; rolled back to '+state.version+': '+msg(e));
        }
    }
    async function execute(request:ManagerRequest):Promise<string>{
        const state=await p.readState();
        if(request.action==='diagnostics')return 'Service '+await status()+'; version '+state.version+(state.pending?'; rollback pending':'');
        if(state.pending)throw Error('Update recovery is pending');
        switch(request.action){
            case 'update':return update(request.version!,state);
            case 'stop':await p.saveState(clean(state.version,false));await stop();return 'Stopped';
            case 'restart':
                await p.saveState(clean(state.version,true));await stop();
                await start(state.version);return 'Restarted';
            case 'start':
                await p.saveState(clean(state.version,true));await start(state.version);return 'Started';
        }
    }
    async function recover():Promise<void>{await rollback(await p.readState());}
    async function monitor():Promise<boolean>{
        const state=await p.readState();
        if(state.pending)return false;
        const observed=await status();
        if(!state.desiredRunning&&observed==='running'){await stop();return false;}
        if(state.desiredRunning&&observed==='running'){await p.ready(state.version);return false;}
        if(!state.desiredRunning||observed!=='stopped')return false;
        await start(state.version);return true;
    }
    return {execute,recover,monitor,status};
}
