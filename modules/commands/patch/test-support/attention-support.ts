import type {Fixture} from './typed-fixture';

const state=async(f:Fixture)=>JSON.parse(await f.ok('status','--json')) as {check:string;dirty:boolean;items:{filename:string;thread:string;state:string;reason:string;archive:string;session:string;number:number}[]};
const threads=async(f:Fixture)=>JSON.parse(await f.ok('threads','--json')) as {state:string;summary:string}[];
const statusRow=(output:string,filename:string)=>output.split('\n').find(line=>line.startsWith(filename+' '))!;

export {state,threads,statusRow};
