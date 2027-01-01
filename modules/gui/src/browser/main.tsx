import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {ProjectOverview} from '@laoban/module-discovery';
import {pages,pageFor,pageTitle,selectionFor} from './navigation';
import type {Page} from './navigation';
import './style.css';

import {useQuery} from './query';
import type {Loading} from './query';
import {Releases} from './releases';
import {Workers} from './workers';
import {Sessions} from './sessions';
import {Deliveries,GitView} from './deliveries';

function useHash(){
    const [hash,setHash]=useState(()=>location.hash);
    useEffect(()=>{
        const update=()=>setHash(location.hash);
        window.addEventListener('hashchange',update);
        return ()=>window.removeEventListener('hashchange',update);
    },[]);
    return hash;
}
function Revision({git}:Pick<ProjectOverview,'git'>){
    if(git.kind==='unavailable')return <span>Git unavailable</span>;
    return <span title={git.commitSha??undefined}><code>{git.commitSha?.slice(0,12)??'No commit'}</code> <span className={git.dirty?'warning':'muted'}>{git.dirty?'Modified':'Clean'}</span></span>;
}
function Overview({data}:{data:ProjectOverview}){
    const {project,git}=data;
    if(project.kind!=='project')return <p role="alert">{project.reason}</p>;
    const version='errors' in project.version?'Unavailable: '+project.version.errors.join('; '):project.version.value??'Unversioned';
    return <><p className="description">{project.identity.description}</p><dl className="facts">
        <dt>Project directory</dt><dd>{project.identity.directory}</dd>
        <dt>Version</dt><dd>{version}</dd>
        <dt>Git revision</dt><dd><Revision git={git}/></dd>
        {git.kind==='repository'&&<><dt>Commit message</dt><dd>{git.commitMessage??'No commit'}</dd><dt>Changed files</dt><dd>{git.changedFiles.length}</dd></>}
    </dl></>;
}
function Navigation({page}:{page:Page}){
    return <nav aria-label="Workbench">{pages.map(([id,label])=><a key={id} href={'#'+id} aria-current={page===id?'page':undefined}>{label}</a>)}</nav>;
}
function Content({page,state,revision,selected}:{page:Page;state:Loading<ProjectOverview>;revision:number;selected:string|undefined}){
    if(page==='releases')return <Releases revision={revision} selected={selected}/>;
    if(page==='workers')return <Workers revision={revision}/>;
    if(page==='sessions')return <Sessions revision={revision} selected={selected}/>;
    if(page==='tasks'||page==='patches')return <Deliveries key={page} page={page} revision={revision} selected={selected}/>;
    if(page==='git')return <GitView state={state} revision={revision} selected={selected}/>;
    if(state.kind==='loading')return <p role="status">Loading project…</p>;
    if(state.kind==='error')return <p role="alert">{state.message}</p>;
    if(page==='overview')return <Overview data={state.data}/>;
    return <p className="muted">This view is not implemented yet.</p>;
}
function App(){
    const hash=useHash(),page=pageFor(hash);
    const [revision,refresh]=useState(0);
    const state=useQuery<ProjectOverview>('/api/project',revision);
    const data=state.kind==='ready'?state.data:undefined;
    return <><header><strong>Laoban</strong><span>{data?.project.kind==='project'?data.project.identity.name:'Workbench'}</span>
        <div className="revision">{data&&<Revision git={data.git}/>}<button onClick={()=>refresh(n=>n+1)}>Refresh</button></div></header>
        <div className="layout"><Navigation page={page}/><main><h1>{pageTitle(page)}</h1><Content page={page} state={state} revision={revision} selected={selectionFor(hash)}/></main></div></>;
}
createRoot(document.getElementById('root')!).render(<App/>);
