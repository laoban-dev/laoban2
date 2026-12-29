import {isErrorsException,makeErrorFromException} from '@laoban/errors';
import type {CliTypeclass,LauncherOutput} from '@laoban/cli-transport';
import {runCommander} from './cli.commander';
import type {RootHelpDetails} from './cli.commander';

/** One stdout tee for a whole application invocation. Command contributors and
 * their test compositions use precisely the same parser and output boundary. */
export async function runCommandApplication<S extends {readonly copyToClipboard?:(text:string)=>Promise<void>}>(
    args:readonly string[],output:LauncherOutput,
    createServices:(output:LauncherOutput['writeOut'],error:LauncherOutput['writeErr'],scriptOutput:LauncherOutput['writeBytes'])=>S,
    register:<C>(cli:CliTypeclass<C>,root:C,services:S)=>void,
    rootHelp?:(services:S)=>Promise<RootHelpDetails>
):Promise<number>{
    let enabled=()=>false;
    let describeRootHelp:()=>Promise<RootHelpDetails>=async()=>({});
    let copyToClipboard:((text:string)=>Promise<void>)|undefined;
    const chunks:Uint8Array[]=[];
    const encoder=new TextEncoder();
    const writeOut:LauncherOutput['writeOut']=text=>{
        if(text&&enabled())chunks.push(encoder.encode(text));
        output.writeOut(text);
    };
    const writeBytes:LauncherOutput['writeBytes']=bytes=>{
        // Capture in write order, before asynchronous writes complete. Copy the
        // bytes so a reused/mutated producer buffer cannot corrupt the report.
        if(bytes.length&&enabled())chunks.push(new Uint8Array(bytes));
        return output.writeBytes(bytes);
    };
    let code:number;
    try{
        code=await runCommander({name:'laoban',description:'Laoban 2'},(cli,root)=>{
            const services=createServices(writeOut,output.writeErr,writeBytes);
            enabled=()=>cli.options<{clip?:boolean}>(root).clip===true;
            copyToClipboard=services.copyToClipboard;
            register(cli,root,services);
            if(rootHelp) describeRootHelp=()=>rootHelp(services);
        },args,{writeOut,writeErr:output.writeErr},rootHelp?()=>describeRootHelp():undefined);
    }catch(error){
        code=1;
        if(isErrorsException(error))for(const problem of error.errors)output.writeErr('Error: '+problem+'\n');
        else output.writeErr((error instanceof Error?error.message:String(error))+'\n');
    }
    if(chunks.length){
        try{
            if(!copyToClipboard)throw Error('Clipboard output is unavailable in this environment');
            // Decode only after concatenation: a UTF-8 character can span raw
            // script output chunks. Ordinary stdout remains byte-for-byte unchanged.
            const joined=new Uint8Array(chunks.reduce((n,chunk)=>n+chunk.length,0));
            let offset=0;
            for(const chunk of chunks){joined.set(chunk,offset);offset+=chunk.length;}
            await copyToClipboard(new TextDecoder('utf-8',{ignoreBOM:true}).decode(joined));
        }catch(error){
            for(const problem of makeErrorFromException('Copy stdout to clipboard',error).errors)
                output.writeErr('Error: '+problem+'\n');
            if(code===0)code=1;
        }
    }
    return code;
}
