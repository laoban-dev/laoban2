import {flatMapErrorsOrK} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';

export interface ServiceProcess {
    readonly executable:string;
    readonly args:readonly string[];
    readonly workingDirectory:string;
}

export interface ServiceDefinition {
    readonly id:string;
    readonly displayName:string;
    readonly process:ServiceProcess;
    readonly gracefulStop?:ServiceProcess;
    readonly stopTimeoutMs?:number;
    readonly startup:'automatic'|'manual';
    readonly restartOnFailure?:{readonly delayMs:number};
}

export type ServiceStatus='absent'|'stopped'|'starting'|'running'|'stopping';

/** Local service administration. Success from start/stop means the requested
 * state has been reached. A stop timeout is an error, not permission to kill
 * the service. Adapters report failures through ErrorsOr. */
export interface ServiceManager {
    readonly install:(definition:ServiceDefinition)=>Promise<ErrorsOr<void>>;
    readonly uninstall:(id:string)=>Promise<ErrorsOr<void>>;
    readonly start:(id:string)=>Promise<ErrorsOr<void>>;
    readonly stop:(id:string)=>Promise<ErrorsOr<void>>;
    readonly status:(id:string)=>Promise<ErrorsOr<ServiceStatus>>;
}

export async function restartService(manager:ServiceManager,id:string):Promise<ErrorsOr<void>>{
    return flatMapErrorsOrK(await manager.stop(id),()=>manager.start(id));
}
