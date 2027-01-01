import type {ProjectHealthQuery} from './health-inspection';
import {registerReleaseRoutes} from './release-http';
import type {ReleaseInspectionQueries} from './release-inspection';
import express from 'express';
import type {DeliveryInspectionQuery} from './delivery-inspection';
import type {Express,Request,Response} from 'express';
import {join} from 'node:path';
import type {Server} from 'node:http';
import {assetNames} from './assets';
import type {SessionInspectionQueries} from '@laoban/session';
import {registerSessionRoutes} from './session-http';
import type {WorkerInspectionQueries} from '@laoban/worker';
import type {ProjectOverviewQuery} from '@laoban/module-discovery';

const loopbackHost=/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i;
const securityHeaders={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"};
const allowedMethod=(request:Request)=>request.method==='GET'||request.method==='HEAD';

export function createWorkbenchApp(assets:string,overview:ProjectOverviewQuery,workers:WorkerInspectionQueries,sessions:SessionInspectionQueries,deliveries:DeliveryInspectionQuery,releases:ReleaseInspectionQueries,health:ProjectHealthQuery):Express{
    const app=express();
    app.disable('x-powered-by');
    app.use((request,response,next)=>{
        response.set(securityHeaders);
        if(!loopbackHost.test(request.headers.host??'')){response.status(403).end();return;}
        if(!allowedMethod(request)){response.set('Allow','GET, HEAD').status(405).end();return;}
        next();
    });
    app.get('/api/health',async(_request,response)=>{
        try{response.json(await health());}
        catch{response.status(500).json({error:'Project health evidence unavailable.'});}
    });
    app.get('/api/project',async(_request,response)=>{
        try{response.json(await overview());}
        catch{response.status(500).json({error:'Project inspection failed; check the workspace configuration.'});}
    });
    app.get('/api/workers',async(_request,response)=>{
        try{response.json(await workers.pool());}
        catch{response.status(500).json({error:'Worker pool inspection failed; check the communication directory and configuration.'});}
    });
    app.get('/api/workers/:id/log',async(request,response)=>{
        const jcl=request.query.jcl;
        if(jcl!==undefined&&typeof jcl!=='string'){response.status(400).json({error:'Expected one JCL identifier'});return;}
        try{response.json(await workers.log(request.params.id,jcl));}
        catch{response.status(500).json({error:'Worker console inspection failed; check the communication directory.'});}
    });
    registerSessionRoutes(app,sessions);
    registerReleaseRoutes(app,releases);
    app.get('/api/deliveries',async(request,response)=>{
        const activity=request.query.activity;
        if(activity!==undefined&&activity!=='1'){response.status(400).json({error:'Expected activity=1'});return;}
        try{response.json(await deliveries(activity==='1'));}
        catch{response.status(500).json({error:'Delivery inspection failed; check Git, configuration and the incoming directory.'});}
    });
    // Cache assets live below .laoban; only these literal filenames are exposed.
    const send=(file:string)=>(_request:Request,response:Response)=>response.sendFile(join(assets,file),{dotfiles:'allow'},error=>{
        if(error&&!response.headersSent)response.status(404).end();
    });
    app.get('/',send('index.html'));
    for(const file of assetNames)app.get('/'+file,send(file));
    app.use((_request,response)=>{response.status(404).end();});
    return app;
}

export function listenWorkbench(assets:string,overview:ProjectOverviewQuery,port:number,workers:WorkerInspectionQueries,sessions:SessionInspectionQueries,deliveries:DeliveryInspectionQuery,releases:ReleaseInspectionQueries,health:ProjectHealthQuery):Promise<Server>{
    const app=createWorkbenchApp(assets,overview,workers,sessions,deliveries,releases,health);
    return new Promise((resolve,reject)=>{
        const server=app.listen(port,'127.0.0.1');
        server.once('error',reject);
        server.once('listening',()=>{server.off('error',reject);resolve(server);});
    });
}
