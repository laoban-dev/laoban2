import {createRequire} from 'node:module';
import {runCommandFixture} from '../../support/test-support/command-fixture.mjs';
const require=createRequire(import.meta.url);
const {registerHistoryCommands}=require('../src');
const {localFileAccess}=require('@laoban/config-discovery/local');
const {readLocalDirectoryEntries}=require('@laoban/filesystem/local');
const {localObservationStore}=require('@laoban/session/local');

// Deliberately no CLI composition, script runner or project discovery service.
export function runHistory(cwd,args,overrides={}){
    return runHistoricalCommand(cwd,['admin',...args],overrides);
}
export function runLog(cwd,args,overrides={}){
    return runHistoricalCommand(cwd,['log',...args],overrides);
}
function runHistoricalCommand(cwd,args,overrides){
    return runCommandFixture(args,(cli,root,out)=>{
        const admin=cli.command(root,'admin');
        registerHistoryCommands(cli,root,admin,{
            configFiles:localFileAccess,list:readLocalDirectoryEntries,
            observationSource:localObservationStore,cwd:()=>cwd,
            output:out.writeOut,error:out.writeErr,...overrides
        });
    });
}
