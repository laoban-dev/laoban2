import {readdir} from 'node:fs/promises';
import type {PatchServices} from '../src';
import {runCli} from './typed-fixture';
import type {Fixture} from './typed-fixture';

interface ThreadRow {id:string;title:string;state:string;revision?:string}
const {nativeCommandServices}=require('./commands.cjs') as {
    nativeCommandServices:(output:PatchServices['output'],error:PatchServices['error'])=>Pick<PatchServices,'rebaseArchive'>
};
const archives=async(f:Fixture)=>(await readdir(f.root)).filter(n=>n.startsWith('review-')&&n.endsWith('.zip'));
const run=(f:Fixture,...args:string[])=>runCli(f.root,['task','start',...args]);
const put=async(f:Fixture,doc:unknown)=>f.put('.laoban/init.yaml',JSON.stringify(doc));
const threadList=async(f:Fixture):Promise<ThreadRow[]>=>JSON.parse(await f.ok('threads','--json')) as ThreadRow[];

export {nativeCommandServices,archives,run,put,threadList};
