import {readFile} from 'node:fs/promises';

interface ThreadView {id:string;title:string;revision:string;check:{revision:string;state:string}}
const bytes=(s:string)=>new TextEncoder().encode(s);
// A file handshake, rather than timing guesses, ensures that the first check
// is genuinely in flight when the second delivery commits and verifies.
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
interface CheckSnapshot {source:string;other:string;revision:string;cwd:string;config:number}
async function waitForFile(path:string):Promise<CheckSnapshot>{
    const deadline=Date.now()+30000;
    for(;;){
        try{return JSON.parse(await readFile(path,'utf8')) as CheckSnapshot;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT'&&!(e instanceof SyntaxError))throw e;}
        if(Date.now()>deadline)throw Error('Timed out waiting for '+path);
        await pause(25);
    }
}

export {type ThreadView,bytes,pause,waitForFile};
