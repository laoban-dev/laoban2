import {runPoolPowerShell} from './pool-powershell';
import type {PowerShellInput} from './pool-powershell';

export interface LoginWorkerLaunch {
    readonly executable:string;
    readonly args:readonly string[];
    readonly cwd:string;
    readonly log:string;
}
export type EnsureLoginWorker=(launch:LoginWorkerLaunch,allowStart:boolean)=>Promise<'started'|'running'>;

const quote=(value:string)=>"'"+value.replace(/'/g,"''")+"'";
/** Use PowerShell only to hide the console and retain startup diagnostics.
 * Pass arguments as literals, not shell expressions; preserve the child exit code. */
export function loginTaskArguments(launch:LoginWorkerLaunch):string{
    const command="$env:Path=[Environment]::GetEnvironmentVariable('Path','Machine')+';'+[Environment]::GetEnvironmentVariable('Path','User')+';'+$env:Path; & "+[launch.executable,...launch.args].map(quote).join(' ')+
        " *> "+quote(launch.log)+"; if ($null -eq $LASTEXITCODE) { exit 1 }; exit $LASTEXITCODE";
    return '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand '+Buffer.from(command,'utf16le').toString('base64');
}

const taskScript=String.raw`
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$name='Laoban Worker '+$identity.User.Value
$description='Laoban environment worker (current Windows user)'
$exe=Join-Path $PSHOME 'powershell.exe'
$existing=Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
if ($existing -and $existing.Description -ne $description) { throw 'A different task already uses this name.' }
if ($existing -and $existing.State -eq 'Running') {
    $action=$existing.Actions
    if ($action.Count -ne 1 -or $action.Execute -ne $exe -or $action.Arguments -ne $p.arguments -or $action.WorkingDirectory -ne $p.cwd) {
        throw 'The running worker uses a different launcher. Stop the worker gracefully before changing it.'
    }
    'running'
    return
}
if (-not $p.allowStart) { throw 'A worker with this computer name is already registered. Stop it before starting the logon task.' }
$action=New-ScheduledTaskAction -Execute $exe -Argument $p.arguments -WorkingDirectory $p.cwd
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
$principal=New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -TaskPath '\' -Description $description -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name -TaskPath '\'
'started'
`;
/** This task uses the existing interactive Windows logon token. No password,
 * elevation or service identity is requested by Laoban. */
export function windowsLoginWorker(run:PowerShellInput=runPoolPowerShell):EnsureLoginWorker{
    return async(launch,allowStart)=>{
        const result=await run('Configure and start worker at sign-in',taskScript,
            {arguments:loginTaskArguments(launch),cwd:launch.cwd,allowStart},'safe');
        if(result!=='running'&&result!=='started')throw Error('Unexpected Windows task status: '+result);
        return result;
    };
}
