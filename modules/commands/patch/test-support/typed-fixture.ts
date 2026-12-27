// Typed boundary for the existing native JavaScript integration fixtures.
import type {TestContext} from 'node:test';
import type {ChangeManifest,PatchServices} from '../src';
import type {SessionDataAccess} from '@laoban/session';
import type {ScriptCommandServices} from '@laoban/command-script';

export interface CliResult {status:number;stdout:string;stderr:string}
export type RunCli=(root:string,args:readonly string[],overrides?:Partial<PatchServices&ScriptCommandServices&{readonly sessionData:SessionDataAccess}>)=>Promise<CliResult>;
export interface FixtureOptions {fail?:boolean;verificationScript?:(temp:string)=>string}
export interface Fixture {
    temp:string;root:string;incoming:string;
    git:(...args:string[])=>string;
    put:(path:string,contents:string)=>Promise<void>;
    sha:()=>string;
    make:(name?:string,overrides?:Partial<ChangeManifest>,file?:string,contents?:string)=>Promise<string>;
    run:(...args:string[])=>Promise<CliResult>;
    ok:(...args:string[])=>Promise<string>;
    bad:(...args:string[])=>Promise<CliResult>;
}
export const {runCli}=require('./cli-fixture.mjs') as {runCli:RunCli};
export const {deliveryFixture,assertCommittedCheck}=require('./delivery-fixture.mjs') as {
    deliveryFixture:(run:RunCli,t:TestContext,options?:FixtureOptions)=>Promise<Fixture>;
    assertCommittedCheck:(f:Fixture,output:string,revision?:string)=>Promise<void>;
};
export const fixture=(t:TestContext,options?:FixtureOptions)=>deliveryFixture(runCli,t,options);

export interface Inbox {pending:unknown;deliveries: {path:string;state:string;integration:string;alreadyPresent:string[];manifest:{change:{id:string}};matchedCommit:{evidence:string}}[]}
