import {createHash} from 'node:crypto';
import type {ErrorsOr} from '@laoban/errors';
import {errors,isErrors,value,makeErrorFromException} from '@laoban/errors';
import type {ExecutionResult,OutputSink} from '@laoban/execution';

export interface SessionRecording {readonly metadata:boolean;readonly plan:boolean;readonly events:boolean;readonly result:boolean}
export const defaultSessionRecording:SessionRecording=Object.freeze({metadata:true,plan:false,events:false,result:true});
export type DocumentName='session.json'|'plan.json'|'result.json';
export interface InvocationParent {
    readonly session:string;readonly rootCommand:string;readonly parentInstance:string
}
export interface InvocationStore {
    readonly id:string;
    document(name:DocumentName,data:unknown):Promise<void>;
    appendEvent(event:unknown):Promise<void>;
}
export interface SessionStore {
    allocate(command?:string,started?:Date):Promise<string>;
    document(id:string,name:DocumentName,data:unknown):Promise<void>;
    appendEvent(id:string,event:unknown):Promise<void>;
    // Optional for existing in-memory and third-party adapters.
    activate?(id:string):Promise<void>;
    deactivate?(id:string):Promise<void>;
    join?(parent:InvocationParent,command:string):Promise<InvocationStore>;
}
export interface Session {
    readonly id:string;
    readonly invocationId?:string;
    readonly rootCommand?:string;
    event(event:unknown):Promise<void>;
}
export interface CommandSummary {readonly succeeded:boolean}
export interface SessionWork<T extends CommandSummary> {readonly commands:ErrorsOr<T>;readonly evidence:readonly string[]}
export interface SessionRun<T extends CommandSummary> extends SessionWork<T> {
    readonly session:string;readonly finalisation:ErrorsOr<void>;readonly succeeded:boolean;
}
export interface SessionRunOptions {
    readonly parent?:InvocationParent;
    readonly completionMetadata?:()=>Promise<unknown>;
    readonly planForSession?:(session:Session)=>unknown;
}
export const problem=(label:string,e:unknown)=>makeErrorFromException(label,e).errors;
export async function runSession<T extends CommandSummary>(
    store:SessionStore,recording:SessionRecording,invocation:unknown,plan:unknown,
    work:(session:Session)=>Promise<SessionWork<T>>,now=()=>new Date(),command="run",options:SessionRunOptions={}
):Promise<ErrorsOr<SessionRun<T>>>{
    let id:string|undefined,active=false;
    let child:InvocationStore|undefined;
    try{
        let started:Date;
        try{
            started=now();
            if(options.parent){
                if(!store.join)throw Error('Session adapter cannot join an invocation');
                id=options.parent.session;
                child=await store.join(options.parent,command);
            }else{
                id=await store.allocate(command,started);
                if(store.activate){await store.activate(id);active=true;}
            }
        }catch(e){return errors(...problem('Initialise session',e));}
        const session:Session={id,rootCommand:options.parent?.rootCommand??command,
            ...(child?{invocationId:child.id}:{}),
            event:async event=>{if(recording.events){if(child)await child.appendEvent(event);else await store.appendEvent(id!,event);}}};
        const document=(name:DocumentName,data:unknown)=>child?child.document(name,data):store.document(session.id,name,data);
        const call=child?{invocationId:child.id,parentInstance:options.parent!.parentInstance,rootCommand:session.rootCommand}:{};
        try{
            if(recording.metadata)await document('session.json',{schema:1,session:id,started:started.toISOString(),invocation,...call});
            if(recording.plan)await document('plan.json',options.planForSession?options.planForSession(session):plan);
        }catch(e){return errors(...problem('Initialise session',e));}
        // Unexpected exceptions deliberately escape: an incomplete session is not success.
        let outcome=await work(session);
        // Close membership before writing the final result. A marker removal
        // failure is evidence failure, not a successful recorded session.
        if(active){
            try{await store.deactivate?.(id);active=false;}
            catch(e){outcome={...outcome,evidence:[...outcome.evidence,...problem('Close session '+id,e)]};}
        }
        const commandsSucceeded=!isErrors(outcome.commands)&&outcome.commands.value.succeeded;
        const evidenceSucceeded=outcome.evidence.length===0;
        let finalisation:ErrorsOr<void>=value(undefined);
        try{
            if(recording.result){
                const completionMetadata=!child&&recording.metadata&&options.completionMetadata?await options.completionMetadata():undefined;
                await document('result.json',{schema:1,session:id,completed:now().toISOString(),
                    commandsSucceeded,evidenceSucceeded,succeeded:commandsSucceeded&&evidenceSucceeded,...outcome,...call,
                    ...(completionMetadata===undefined?{}:{completionMetadata})});
            }
        }catch(e){finalisation=errors(...problem('Finalise session '+id,e));}
        return value({...outcome,session:id,finalisation,succeeded:commandsSucceeded&&evidenceSucceeded&&!isErrors(finalisation)});
    }finally{
        if(active&&id!==undefined)await store.deactivate?.(id).catch(()=>undefined);
    }
}
/** FIFO promise serialization; a failed operation does not poison later jobs. */
export interface Serial {
    run<T>(work:()=>Promise<T>):Promise<T>;
}
export function createSerial():Serial{
    let tail:Promise<void>=Promise.resolve();
    function run<T>(work:()=>Promise<T>):Promise<T>{
        const result=tail.then(work);
        tail=result.then(()=>{},()=>{});
        return result;
    }
    return {run};
}
export type ByteOutput=(bytes:Uint8Array)=>void|Promise<void>;
export interface InstanceLog {
    write:ByteOutput;
    close():Promise<void>;
    replay(output:ByteOutput):Promise<void>;
}
export interface InstanceLogStore {
    acquire(session:string,path:string):Promise<InstanceLog>;
    project(session:string,path:string,directory:string):Promise<void>;
}
export interface InstanceRequest {
    readonly id:string;readonly path:string;readonly directory:string;readonly exclusive:boolean;readonly header?:string;
}
export interface RecordedInstance {
    readonly command:ErrorsOr<ExecutionResult>;readonly evidence:readonly string[];
}
/** Console publication and durable recording are distinct from command success.
 * A mandatory log acquisition failure prevents dispatch; later failures do not
 * change the command result or dependency routing. */
export interface InstanceRecorder {
    run(session:Session,request:InstanceRequest,dispatch:(sink:OutputSink)=>Promise<ErrorsOr<ExecutionResult>>):Promise<RecordedInstance>;
}
export function createInstanceRecorder(store:InstanceLogStore,output:ByteOutput):InstanceRecorder{
    const consoleQueue=createSerial();
    async function run(session:Session,request:InstanceRequest,dispatch:(sink:OutputSink)=>Promise<ErrorsOr<ExecutionResult>>):Promise<RecordedInstance>{
        const evidence:string[]=[];
        const attempt=async(label:string,work:()=>void|Promise<void>)=>{
            try{await work();return true;}catch(e){evidence.push(...problem(request.id+': '+label,e));return false;}
        };
        let log:InstanceLog;
        try{log=await store.acquire(session.id,request.path);}
        catch(e){
            evidence.push(...problem(request.id+': Acquire instance log',e));
            return {command:errors('Command not executed: mandatory instance log unavailable'),evidence};
        }
        const header=async()=>{if(request.header)await output(new TextEncoder().encode(request.header));};
        const event=(kind:string,extra={})=>attempt('Publish '+kind+' event',()=>session.event({kind,instance:request.id,time:new Date().toISOString(),...extra}));
        const execute=async()=>{
            await event('started');
            let logOk=true,consoleOk=true;
            if(request.exclusive)consoleOk=await attempt('Show command',header);
            let command:ErrorsOr<ExecutionResult>;
            try{
                command=await dispatch(async chunk=>{
                    if(logOk)logOk=await attempt('Write instance log',()=>log.write(chunk.content));
                    if(request.exclusive&&consoleOk)consoleOk=await attempt('Stream console',()=>output(chunk.content));
                });
            }finally{await attempt('Close instance log',()=>log.close());}
            await event('completed',{command});
            return command;
        };
        const command=request.exclusive?await consoleQueue.run(execute):await execute();
        // Projection and replay use the already closed log. Each is attempted
        // independently, including for expected command failures.
        await Promise.all([
            attempt('Project directory log',()=>store.project(session.id,request.path,request.directory)),
            ...(request.exclusive?[]:[consoleQueue.run(async()=>{
                await attempt('Show command',header);
                await attempt('Replay console',()=>log.replay(output));
            })])
        ]);
        return {command,evidence};
    }
    return {run};
}

// Lowercase ASCII with an escaping alphabet, safe on case-insensitive Windows
// filesystems (including reserved device names); long identities use a digest.
export function portableComponent(raw:string):string{
    const encoded=Array.from(Buffer.from(raw),b=>b>=97&&b<=122||b>=48&&b<=57||b===45||b===95?String.fromCharCode(b):'%'+b.toString(16).padStart(2,'0')).join('');
    return encoded.length<=120?'id-'+encoded:'hash-'+createHash('sha256').update(raw).digest('hex');
}
/** Preserve links to existing sessions written with the former encoding. */
export const legacyInstanceLogPath=(id:string,module:string|null,project:string)=>'logs/'+(module===null?'project-'+portableComponent(project):'module-'+portableComponent(module))+'/'+portableComponent(id)+'.log';

/** Readable npm-style identities: @scope/name -> @scope_name.
 * The literal underscore and escape marker are escaped, so '/' is not
 * confused with '_'. Uppercase bytes are escaped for Windows case folding.
 * Every owner has a project-/module- prefix; bound long components. */
export function readableLogComponent(raw:string):string{
    const bytes=Buffer.from(raw);
    const encoded=Array.from(bytes,(b,i)=>
        b===47?'_':b>=97&&b<=122||b>=48&&b<=57||b===45||b===64||b===46&&i!==bytes.length-1
            ?String.fromCharCode(b):'~'+b.toString(16).padStart(2,'0')).join('');
    // '~h-' cannot be produced by byte escaping (two hex digits after '~').
    return encoded.length<=120&&encoded.length?encoded:'~h-'+createHash('sha256').update(raw).digest('hex');
}
const ordinal=(n:number)=>String(n).padStart(3,'0');
/** Concrete plan groups have unique IDs within a session. A step ID is
 * unique within its group and module; the owner directory separates modules.
 * Keep the graph identity unchanged, only give its log a readable filename. */
export interface InstanceLogLabel {readonly script:string;readonly step:number;readonly group:number}
export function instanceLogName(id:string,label?:InstanceLogLabel):string{
    if(label===undefined)return '~i-'+readableLogComponent(id)+'.log';
    const positive=(n:number)=>Number.isSafeInteger(n)&&n>0;
    if(!positive(label.step)||!positive(label.group))throw Error('Invalid log step or group');
    return readableLogComponent(label.script)+'-step-'+ordinal(label.step)+'-group-'+ordinal(label.group)+'.log';
}
export const instanceLogPath=(id:string,module:string|null,project:string,label?:InstanceLogLabel)=>
    'logs/'+(module===null?'project-'+readableLogComponent(project):'module-'+readableLogComponent(module))+'/'+instanceLogName(id,label);

export * from "./observation";

export * from "./history";
export * from './metrics';

/** Passed only to child commands, never written to process.env by Laoban. */
export const sessionEnvironmentVariable='LAOBAN_SESSION';
export const sessionRootEnvironmentVariable='LAOBAN_SESSION_ROOT';
export const sessionCommandEnvironmentVariable='LAOBAN_SESSION_COMMAND';
export const sessionParentEnvironmentVariable='LAOBAN_PARENT_INSTANCE';
export interface InheritedSession extends InvocationParent {readonly root:string}
export function inheritedSession(env:Readonly<Record<string,string|undefined>>):InheritedSession|undefined{
    const session=env[sessionEnvironmentVariable],root=env[sessionRootEnvironmentVariable],
        rootCommand=env[sessionCommandEnvironmentVariable],parentInstance=env[sessionParentEnvironmentVariable];
    return session&&root&&rootCommand&&parentInstance?{session,root,rootCommand,parentInstance}:undefined;
}
export function sessionEnvironment(session:Session,root:string,parentInstance:string):Record<string,string>{
    return {[sessionEnvironmentVariable]:session.id,[sessionRootEnvironmentVariable]:root,
        [sessionCommandEnvironmentVariable]:session.rootCommand??'run',[sessionParentEnvironmentVariable]:parentInstance};
}
export const sessionInstanceId=(session:Session,id:string)=>session.invocationId?JSON.stringify([session.invocationId,id]):id;
export function sessionLogPath(session:Session,path:string):string{
    if(!session.invocationId)return path;
    const slash=path.lastIndexOf('/');
    return path.slice(0,slash+1)+'~v-'+readableLogComponent(session.invocationId)+'-'+path.slice(slash+1);
}

export * from "./session-history";

export * from './observation-files';

export * from './timeline';
