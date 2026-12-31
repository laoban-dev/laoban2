import {open} from 'node:fs/promises';

/** Bounded observation of a recorded file; the caller validates its session path. */
export async function readSessionLogTail(path:string,maxBytes:number){
    const file=await open(path,'r');
    try{
        const size=(await file.stat()).size,offset=Math.max(0,size-maxBytes);
        const buffer=Buffer.alloc(size-offset);
        const {bytesRead}=await file.read(buffer,0,buffer.length,offset);
        return {text:buffer.subarray(0,bytesRead).toString('utf8'),truncated:offset>0};
    }finally{await file.close();}
}
