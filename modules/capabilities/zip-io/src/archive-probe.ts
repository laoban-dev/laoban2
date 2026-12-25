import {lstat,open} from 'node:fs/promises';

/** Discover one exact root member without inflating any archive contents.
 * Ordinary and unsupported ZIPs are not delivery candidates. Full decoding
 * and validation are still required before a recognised archive is used. */
export async function archiveContainsMember(path:string,member:string):Promise<boolean>{
    let file:Awaited<ReturnType<typeof open>>|undefined;
    try{
        if(!(await lstat(path)).isFile())return false;
        file=await open(path,'r');
        const {size}=await file.stat();
        if(size<22)return false;
        const read=async(position:number,length:number)=>{
            const bytes=Buffer.alloc(length);let offset=0;
            while(offset<length){const {bytesRead}=await file!.read(bytes,offset,length-offset,position+offset);if(!bytesRead)throw Error('Incomplete ZIP metadata');offset+=bytesRead;}
            return bytes;
        };
        // The end-of-central-directory record is followed by at most 65535
        // comment bytes. Check the comment length to avoid false signatures.
        const tailLength=Math.min(size,22+65535),tailOffset=size-tailLength,tail=await read(tailOffset,tailLength);
        for(let end=tail.length-22;end>=0;end--){
            if(tail.readUInt32LE(end)!==0x06054b50||end+22+tail.readUInt16LE(end+20)!==tail.length)continue;
            const count=tail.readUInt16LE(end+10),length=tail.readUInt32LE(end+12),start=tail.readUInt32LE(end+16);
            // Single-disk, conventional ZIP only. Delivery packages contain
            // three short names; a 1 MiB directory is more than sufficient.
            if(tail.readUInt16LE(end+4)||tail.readUInt16LE(end+6)||tail.readUInt16LE(end+8)!==count||count===65535||length>1024*1024||start+length!==tailOffset+end)return false;
            const central=await read(start,length),name=Buffer.from(member,'utf8');
            let offset=0;
            for(let i=0;i<count;i++){
                if(offset+46>central.length||central.readUInt32LE(offset)!==0x02014b50)return false;
                const nameLength=central.readUInt16LE(offset+28),next=offset+46+nameLength+central.readUInt16LE(offset+30)+central.readUInt16LE(offset+32);
                if(next>central.length)return false;
                if(central.subarray(offset+46,offset+46+nameLength).equals(name))return true;
                offset=next;
            }
            return false;
        }
        return false;
    }catch{return false;}
    finally{await file?.close();}
}
