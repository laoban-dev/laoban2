import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {ProjectOverview} from '@laoban/module-discovery';
import {pages,pageFor,pageTitle} from './navigation';
import type {Page} from './navigation';
import './style.css';

type Loading={kind:'loading'}|{kind:'error';message:string}|{kind:'ready';data:ProjectOverview};

function useProject(){
    const [state,setState]=useState<Loading>({kind:'loading'});
    const [revision,refresh]=useState(0);
    useEffect(()=>{
        const controller=new AbortController();
        setState({kind:'loading'});
        fetch('/api/project',{signal:controller.signal}).then(response=>{
            if(!response.ok)throw Error('Unable to inspect project ('+response.status+')');
            return response.json() as Promise<ProjectOverview>;
        }).then(data=>setState({kind:'ready',data})).catch(error=>{
            if(!controller.signal.aborted)setState({kind:'error',message:String(error)});
        });
        return ()=>controller.abort();
    },[revision]);
    return {state,refresh:()=>refresh(n=>n+1)};
}
function usePage(){
    const [page,setPage]=useState(()=>pageFor(location.hash));
    useEffect(()=>{
        const update=()=>setPage(pageFor(location.hash));
        window.addEventListener('hashchange',update);
        return ()=>window.removeEventListener('hashchange',update);
    },[]);
    return page;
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
function Content({page,state}:{page:Page;state:Loading}){
    if(state.kind==='loading')return <p role="status">Loading project…</p>;
    if(state.kind==='error')return <p role="alert">{state.message}</p>;
    if(page==='overview')return <Overview data={state.data}/>;
    return <p className="muted">This view is not implemented yet.</p>;
}
function App(){
    const page=usePage();
    const {state,refresh}=useProject();
    const data=state.kind==='ready'?state.data:undefined;
    return <><header><strong>Laoban</strong><span>{data?.project.kind==='project'?data.project.identity.name:'Workbench'}</span>
        <div className="revision">{data&&<Revision git={data.git}/>}<button onClick={refresh}>Refresh</button></div></header>
        <div className="layout"><Navigation page={page}/><main><h1>{pageTitle(page)}</h1><Content page={page} state={state}/></main></div></>;
}
createRoot(document.getElementById('root')!).render(<App/>);
