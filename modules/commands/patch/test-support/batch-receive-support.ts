import {utimes} from 'node:fs/promises';
import type {Fixture,CliResult} from './typed-fixture';

const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};
/** Synchronise on actual worker admission rather than wall-clock assumptions.
 * A completed receive before the barrier is an immediate diagnostic failure,
 * and the generous watchdog bounds a genuine deadlock on a loaded host. */
async function waitForChecks(receiving:Promise<CliResult>,ready:Promise<void>,describe:()=>string,timeoutMs=120000){
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
        await Promise.race([
            ready,
            receiving.then(result=>{throw Error('Receive finished before expected checks started: '+describe()+'\n'+result.stdout+'\n'+result.stderr);}),
            new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(Error('Timed out waiting for checks: '+describe())),timeoutMs);})
        ]);
    }finally{if(timer!==undefined)clearTimeout(timer);}
}
interface StatusRow {number?:number;filename:string;state:string;title?:string;revision?:string;session?:string;reason?:string;archive?:string}
const status=async(f:Fixture)=>JSON.parse(await f.ok('status','--json')) as {items:StatusRow[]};
const task={id:'remote-workers',title:'Remote Workers'};
const identity=(id:string)=>({thread:task,change:{id,attempt:1}});
async function configure(f:Fixture,dispatch:boolean){
    await f.put('.laoban/config.yaml',JSON.stringify({patches:{directory:f.incoming},workers:{dispatch}}));
    await f.put('third.txt','original\n');f.git('add','third.txt');f.git('commit','-qm','third file');
}
async function arrival(path:string,n:number){await utimes(path,n,n);}

export {deferred,waitForChecks,type StatusRow,status,task,identity,configure,arrival};
