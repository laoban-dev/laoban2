#!/usr/bin/env node
import {runLaoban} from './launcher';

runLaoban(process.argv.slice(2),{
    writeOut:text=>{process.stdout.write(text);},
    writeErr:text=>{process.stderr.write(text);},
    writeBytes:bytes=>new Promise<void>((resolve,reject)=>process.stdout.write(bytes,e=>e?reject(e):resolve()))
}).then(code=>{process.exitCode=code;}).catch(error=>{
    process.stderr.write((error instanceof Error?error.message:String(error))+'\n');
    process.exitCode=1;
});
