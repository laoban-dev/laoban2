import type {DeliveryResult,DeliverySession} from '../index';
import {deliveryProgressLabel} from './progress';
import type {VerificationBatch} from './verification-batch';

interface Member {
    revision:string;
    filename:string;
    result:DeliveryResult;
    session:DeliverySession;
}

function reportMembers(members:readonly Member[],full:boolean,output:(text:string)=>void){
    if(full)output('Local batch check includes '+members.length+' deliveries:\n'+members.map(m=>'  '+deliveryProgressLabel(m.result)+' — '+m.filename).join('\n')+'\n');
}

/** Local receive sessions wait for one check after intake, not for each other.
 * Only the final member owns the actual check and failure handover. */
export function localVerificationBatch(full=false){
    const members:Member[]=[];
    const queued:Promise<void>[]=[];
    let release!:()=>void;
    const complete=new Promise<void>(resolve=>{release=resolve;});
    let failure:unknown,failed=false;
    return {
        async join(member:Member){
            members.push(member);
            member.result.phase='check queued';
            const update=member.session.update?.()??Promise.resolve();
            queued.push(update);
            void update.catch(()=>{});
            await complete;
            if(failed)throw failure;
        },
        async verify(safe:()=>Promise<boolean>,run:(member:Member)=>Promise<void>,output:(text:string)=>void){
            try{
                await Promise.all(queued);
                const last=members.at(-1);
                if(!last)return;
                if(!await safe()){
                    output('Local check deferred: recover the interrupted delivery or clean the working tree first.\n');
                    return;
                }
                if(members.length>1){
                    const batch:VerificationBatch={revision:last.revision,session:last.session.id,members:members.map(m=>({revision:m.revision,filename:m.filename,session:m.session.id}))};
                    reportMembers(members,full,output);
                    for(const m of members){m.result.batch=batch;m.result.phase='check running';await m.session.update?.();}
                }
                try{await run(last);}catch(error){failed=true;failure=error;}
                for(const m of members){
                    if(m===last)continue;
                    Object.assign(m.result,{check:last.result.check,headMoved:last.result.headMoved,archive:last.result.archive,failureReport:last.result.failureReport,phase:last.result.phase});
                }
            }catch(error){failed=true;failure=error;}
            finally{release();}
        }
    };
}
