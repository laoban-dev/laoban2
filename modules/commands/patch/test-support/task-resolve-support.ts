import assert from 'node:assert/strict';
import type {Recovery} from '../src/recent-recoveries';
import type {AttentionAction,AttentionStage} from '../src/attention-actions';
import type {PatchServices} from '../src';
import {runCli} from './typed-fixture';
import type {Fixture} from './typed-fixture';

interface Item {number:number;filename:string;state:string;session:string;archive?:string;resolution?:{copied:boolean}}
interface Task {id:string;history:{number:number;session:string;state:string;filename:string}[];resolutions:{copied:boolean;session:string}[]}
const status=async(f:Fixture)=>(JSON.parse(await f.ok('status','--json')) as {items:Item[];recent:{number:number}[]});
const taskStatus=async(f:Fixture,pattern?:string)=>{
    const r=await runCli(f.root,['task','status',...(pattern?[pattern]:[]),'--json']);
    assert.equal(r.status,0,r.stderr);return (JSON.parse(r.stdout) as {tasks:Task[]}).tasks;
};
const resolve=async(f:Fixture,select:string|undefined,copyToClipboard:NonNullable<PatchServices['copyToClipboard']>)=>
    runCli(f.root,['task','resolve',...(select?[select]:[])],{copyToClipboard});
const other={thread:{id:'migration',title:'Migration'},change:{id:'second',attempt:1}};
interface Link {target:{number:number;session:string;key:string};response:{number?:number;filename:string};state:string}
const linkedStatus=async(f:Fixture)=>JSON.parse(await f.ok('status','--json')) as {items:Item[];links:Link[];actions:Record<AttentionStage,AttentionAction[]>;recovered:Recovery[]};
const reference=(row:Item,key='review/first')=>({number:row.number,session:row.session,key});

export {type Item,status,taskStatus,resolve,other,type Link,linkedStatus,reference};
