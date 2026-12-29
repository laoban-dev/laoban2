import {createPrivateKey,createPublicKey,generateKeyPairSync,sign,verify} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import type {ManagerRequest} from '@laoban/manager';
import {parseRequest,requestExpired} from '@laoban/manager';
type Unsigned=Omit<ManagerRequest,'signature'>;
const canonical=(r:Unsigned)=>Buffer.from(JSON.stringify(['laoban-manager-v1',r.id,r.worker,r.action,r.version??null,r.issuedAt]),'utf8');
export async function generateManagementKeys(privatePath:string,publicPath:string):Promise<void>{
    const pair=generateKeyPairSync('ed25519');
    await writeFile(privatePath,pair.privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600});
    await writeFile(publicPath,pair.publicKey.export({type:'spki',format:'pem'}),{flag:'wx'});
}
export async function signManagementRequest(request:Unsigned,keyPath:string):Promise<ManagerRequest>{
    const key=createPrivateKey(await readFile(keyPath));
    if(key.asymmetricKeyType!=='ed25519')throw Error('Expected Ed25519 management private key');
    return parseRequest({...request,signature:sign(null,canonical(request),key).toString('base64')});
}
export async function verifyManagementRequest(request:ManagerRequest,keyPath:string,now:number,allowExpired=false):Promise<void>{
    const key=createPublicKey(await readFile(keyPath));
    if(key.asymmetricKeyType!=='ed25519'||!verify(null,canonical(request),key,Buffer.from(request.signature,'base64')))
        throw Error('Unauthenticated management request: '+request.id);
    if(request.issuedAt>now+60_000||(!allowExpired&&requestExpired(request,now)))throw Error('Expired management request: '+request.id);
}

export interface EvidenceCodec {
    encode<T>(context:string,value:T):unknown;
    decode<T>(context:string,envelope:unknown):T;
}
const evidenceBytes=(context:string,value:unknown)=>Buffer.from(JSON.stringify(['laoban-manager-evidence-v1',context,value]),'utf8');
export async function evidenceCodec(keyPath:string,writer=false):Promise<EvidenceCodec>{
    const bytes=await readFile(keyPath);
    const privateKey=writer?createPrivateKey(bytes):undefined;
    const publicKey=createPublicKey(privateKey??bytes);
    if(publicKey.asymmetricKeyType!=='ed25519')throw Error('Expected Ed25519 manager evidence key');
    return {
        encode:(context,value)=>{
            if(!privateKey)throw Error('Evidence signing requires the manager private key');
            return {value,signature:sign(null,evidenceBytes(context,value),privateKey).toString('base64')};
        },
        decode:<T>(context:string,envelope:unknown):T=>{
            const e=envelope as {value:unknown;signature:string}|null;
            if(!e||typeof e.signature!=='string'||!verify(null,evidenceBytes(context,e.value),publicKey,Buffer.from(e.signature,'base64')))
                throw Error('Unauthenticated manager evidence: '+context);
            return e.value as T;
        }
    };
}
