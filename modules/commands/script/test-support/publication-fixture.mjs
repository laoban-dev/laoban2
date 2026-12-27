// Shared fixtures for the publication integration test files.
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {runCli} from './cli-fixture.mjs';

const {parse}=createRequire(import.meta.url)('yaml');
const root=fileURLToPath(new URL('../../../../',import.meta.url));
const cli=join(root,'modules','commands','script','test-support','entry.cjs');
const args=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',join(root,'tsconfig.json'),cli];
const read=async path=>JSON.parse(await readFile(path,'utf8'));
const planForWithToken=(name,...extra)=>{
    const run=spawnSync(process.execPath,[...args,name,'--dry-run','--json',...extra],{cwd:root,encoding:'utf8',timeout:60000,env:{...process.env,NPM_TOKEN:'fixture-never-printed'}});
    assert.equal(run.status,0,run.stderr);assert.doesNotMatch(run.stdout+run.stderr,/fixture-never-printed/);
    return JSON.parse(run.stdout);
};
const planFor=async(name,...extra)=>{
    const run=await runCli(root,[name,'--dry-run','--json',...extra]);
    assert.equal(run.status,0,run.stderr);
    return JSON.parse(run.stdout);
};
const reachable=(plan,from,to,seen=new Set())=>from===to||(!seen.has(from)&&!!seen.add(from)&&plan.edges.filter(e=>e.from===from).some(e=>reachable(plan,e.to,to,seen)));
function parseVersionForPlan(commands){return commands.find(c=>c.startsWith('git tag -a v')).split(' ')[3].slice(1);}

export {parse, root, args, read, planFor, planForWithToken, reachable, parseVersionForPlan};
