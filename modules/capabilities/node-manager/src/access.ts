import type {RenameFile} from '@laoban/filesystem';
import type {WorkerStore} from '@laoban/worker';
import type {ServiceManager} from '@laoban/service';

export interface ManagerAccess {
    readonly rename:RenameFile;
    readonly acquireOwnership:(root:string,name:string)=>Promise<()=>Promise<void>>;
    readonly workerStore:(root:string)=>Promise<WorkerStore>;
    readonly serviceManager:(settings:{directory:string;wrapperExecutable:string;account:'LocalService'|'NetworkService'|'LocalSystem'})=>ServiceManager;
}
