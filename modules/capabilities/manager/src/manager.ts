import type {ManagerRequest,ManagerResult,ManagerStore} from './protocol';
export interface RequestJournal {
    /** First admission persists before side effects. Existing unfinished records
     * are ambiguous and must not be automatically executed a second time. */
    claim(request:ManagerRequest):Promise<boolean>;
    result(id:string):Promise<ManagerResult|undefined>;
    finish(result:ManagerResult):Promise<void>;
}
export async function handleRequest(store:ManagerStore,journal:RequestJournal,request:ManagerRequest,execute:(request:ManagerRequest)=>Promise<string>):Promise<ManagerResult>{
    const previous=await journal.result(request.id);
    if(previous){await store.finish(previous);return previous;}
    const claimed=await journal.claim(request);
    let result:ManagerResult;
    try{
        if(!claimed)throw Error('Previous manager invocation was interrupted; inspect current service state');
        result={id:request.id,worker:request.worker,status:'succeeded',message:await execute(request)};
    }catch(e){result={id:request.id,worker:request.worker,status:'failed',message:e instanceof Error?e.message:String(e)};}
    await journal.finish(result);
    await store.finish(result);
    return result;
}
