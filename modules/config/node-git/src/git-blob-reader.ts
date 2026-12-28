import {spawn} from 'node:child_process';

const oidPattern=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export const maxBlobBytes=32*1024*1024;
export type ReadGitBlob=(oid:string)=>Promise<Uint8Array>;
type BlobResponse={bytes:Uint8Array}|{error:string};

/** Git's header is text; the payload is exactly size bytes followed by LF.
 * A valid negative reply is different from a lost protocol boundary. */
export function parseBatchHeader(header:string,oid:string){
    if(header===oid+' missing')return undefined;
    const match=/^([a-f0-9]+) (blob|tree|commit|tag) (\d+)$/.exec(header);
    if(!match||match[1]!==oid)throw Error('Invalid Git batch object header');
    const size=Number(match[3]);
    if(!Number.isSafeInteger(size))throw Error('Invalid Git batch object size');
    return {type:match[2]!,size};
}

/** Consume one framed response at a time. Never decode blob contents as text
 * or retain completed objects. The only retained bytes are unread output. */
export function batchBlobResponses(output:AsyncIterable<Uint8Array>,limit=maxBlobBytes){
    const chunks=output[Symbol.asyncIterator]();
    let pending=Buffer.alloc(0);
    const refill=async()=>{
        while(!pending.length){
            const next=await chunks.next();
            if(next.done)return false;
            pending=Buffer.from(next.value);
        }
        return true;
    };
    const header=async()=>{
        let line='';
        while(await refill()){
            const end=pending.indexOf(10),length=end<0?pending.length:end;
            if(line.length+length>128)throw Error('Git batch header too long');
            line+=pending.subarray(0,length).toString('latin1');
            pending=pending.subarray(end<0?length:length+1);
            if(end>=0)return line;
        }
        throw Error('Truncated Git batch header');
    };
    const consume=async(length:number,target?:Uint8Array)=>{
        let offset=0;
        while(offset<length){
            if(!await refill())throw Error('Truncated Git batch object');
            const count=Math.min(length-offset,pending.length);
            target?.set(pending.subarray(0,count),offset);
            pending=pending.subarray(count);offset+=count;
        }
    };
    return {
        read:async(oid:string):Promise<BlobResponse>=>{
            const info=parseBatchHeader(await header(),oid);
            if(!info)return {error:'Missing Git blob: '+oid};
            const error=info.type!=='blob'?'Expected Git blob: '+oid:info.size>limit?'Git blob exceeds byte limit: '+oid:undefined;
            const bytes=error===undefined?new Uint8Array(info.size):undefined;
            // Even a valid but unusable object must be consumed so later
            // independent file reads can report their own results.
            await consume(info.size,bytes);
            if(!await refill()||pending[0]!==10)throw Error('Invalid Git batch object terminator');
            pending=pending.subarray(1);
            return bytes===undefined?{error:error!}:{bytes};
        },
        end:async()=>{if(await refill())throw Error('Unexpected trailing Git batch output');}
    };
}

/** Own one unbuffered Git batch process for a sequential acquisition. A
 * framing/process failure poisons the scope; valid per-object failures do not.
 * Always close and await the child, including when the consumer throws. */
export async function withGitBlobReader<T>(root:string,work:(read:ReadGitBlob)=>Promise<T>):Promise<T>{
    const child=spawn('git',['--no-optional-locks','-C',root,'cat-file','--batch'],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    let processError:Error|undefined,inputError:Error|undefined,broken:unknown;
    let stderr='',active=true,busy=false;
    const closed=new Promise<{code:number|null;signal:NodeJS.Signals|null}>(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
    child.on('error',error=>{processError=error;});
    child.stdin.on('error',error=>{inputError=error;});
    child.stderr.on('data',(bytes:Buffer)=>{if(stderr.length<8192)stderr+=bytes.toString('utf8').slice(0,8192-stderr.length);});
    const responses=batchBlobResponses(child.stdout);
    const read:ReadGitBlob=async oid=>{
        if(!active||broken!==undefined)throw Error('Git blob reader is closed');
        if(!oidPattern.test(oid))throw Error('Expected exact Git object ID');
        if(busy)throw Error('Git blob reader requires sequential reads');
        busy=true;
        try{
            let response:BlobResponse;
            try{
                await new Promise<void>((resolve,reject)=>child.stdin.write(oid+'\n',error=>error?reject(error):resolve()));
                response=await responses.read(oid);
            }catch(error){broken=error;throw error;}
            if('error' in response)throw Error(response.error);
            return response.bytes;
        }finally{busy=false;}
    };
    try{
        const result=await work(read);
        active=false;
        if(busy)throw Error('Git blob reader has an unfinished read');
        if(broken!==undefined)throw broken;
        child.stdin.end();
        await responses.end();
        const {code,signal}=await closed;
        if(processError||inputError||code!==0)throw processError??inputError??Error('Git batch failed ('+(signal??code)+'): '+stderr.trim());
        return result;
    }catch(error){
        active=false;
        child.stdin.destroy();
        child.stdout.destroy();
        child.kill();
        await closed;
        throw error;
    }
}
