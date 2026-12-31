import type {Express,Request,Response} from 'express';
import {validObservationSession,validObservationLogPath} from '@laoban/session';
import type {SessionInspectionQueries,SessionHistoryOptions} from '@laoban/session';

type Handler=(request:Request,response:Response)=>Promise<void>;
const guarded=(handler:Handler):Handler=>async(request,response)=>{
    try{await handler(request,response);}
    catch{response.status(500).json({error:'Session inspection failed; check recorded workspace evidence.'});}
};
function listOptions(request:Request):SessionHistoryOptions|undefined{
    const last=request.query.last??'50',status=request.query.status;
    if(typeof last!=='string'||!/^\d+$/.test(last)||Number(last)<1||Number(last)>200)return undefined;
    if(status!==undefined&&(typeof status!=='string'||!['passed','failed','unknown','timed-out'].includes(status)))return undefined;
    return {last,...(typeof status==='string'?{status}:{})};
}
const forSession=(handler:(id:string,request:Request,response:Response)=>Promise<void>)=>guarded(async(request,response)=>{
    const id=request.params.id;
    if(!validObservationSession(id)){response.status(400).json({error:'Invalid session identifier'});return;}
    await handler(id,request,response);
});

export function registerSessionRoutes(app:Express,sessions:SessionInspectionQueries):void{
    app.get('/api/sessions',guarded(async(request,response)=>{
        const options=listOptions(request);
        if(!options){response.status(400).json({error:'Expected 1–200 sessions and a valid status'});return;}
        response.json(await sessions.list(options));
    }));
    app.get('/api/sessions/:id',forSession(async(id,_request,response)=>{
        const detail=await sessions.detail(id);
        if(!detail){response.status(404).json({error:'Session not found'});return;}
        response.json(detail);
    }));
    app.get('/api/sessions/:id/log',forSession(async(id,request,response)=>{
        const path=request.query.path;
        if(!validObservationLogPath(path)){response.status(400).json({error:'Expected one recorded log path'});return;}
        response.json(await sessions.log(id,path));
    }));
    app.get('/api/sessions/:id/failure',forSession(async(id,_request,response)=>{
        response.json(await sessions.failure(id));
    }));
}
