import type {Express,Request,Response} from 'express';
import type {ReleaseInspectionQueries} from './release-inspection';

type Handler=(request:Request,response:Response)=>Promise<void>;
const guarded=(handler:Handler):Handler=>async(request,response)=>{
    try{await handler(request,response);}
    catch{response.status(500).json({error:'Release inspection failed; check local Git history and the selected release.'});}
};
const versionText=(version:unknown):version is string=>typeof version==='string'&&version.length>0&&version.length<=255&&/^[A-Za-z0-9.+-]+$/.test(version);
const patchNumber=(text:unknown)=>typeof text==='string'&&/^[1-9][0-9]*$/.test(text)&&Number.isSafeInteger(Number(text))?Number(text):undefined;
export function registerReleaseRoutes(app:Express,releases:ReleaseInspectionQueries):void{
    app.get('/api/releases',guarded(async(_request,response)=>{response.json(await releases.history());}));
    app.get('/api/releases/changes',guarded(async(request,response)=>{
        const since=request.query.since;
        if(since!==undefined&&!versionText(since)){response.status(400).json({error:'Expected one release version'});return;}
        response.json(await releases.changes(since));
    }));
    app.get('/api/releases/show/:version',guarded(async(request,response)=>{
        const {version}=request.params;
        if(!versionText(version)){response.status(400).json({error:'Invalid release version'});return;}
        response.json(await releases.show(version));
    }));
    app.get('/api/releases/patch/:number',guarded(async(request,response)=>{
        const number=patchNumber(request.params.number);
        if(number===undefined){response.status(400).json({error:'Expected a positive patch number'});return;}
        response.json(await releases.patch(number));
    }));
}
