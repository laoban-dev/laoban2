// Build-time tool: execute current sources even when dependency dist directories are absent.
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {packCatalogue} from '../../modules/capabilities/node-init/scripts/pack-catalogue.mjs';
const require=createRequire(new URL('../../modules/capabilities/node-init/package.json',import.meta.url));
const {valueOrThrow}=require('@laoban/errors');
const {encodeArchive,localFiles,decodeArchive}=require('@laoban/zip-io');
const {createLocalInit,digest}=require('./src/index');
const {createLocalWalker}=require('@laoban/directory-walker-local');
const {inspectLocalPath,readLocalDirectoryEntries,readLocalTextFile}=require('@laoban/filesystem-local');
const {listProjectFiles}=createLocalWalker(readLocalDirectoryEntries,readLocalTextFile);
const {directoryDemoSource}=createLocalInit(inspectLocalPath,readLocalDirectoryEntries,localFiles(listProjectFiles),decodeArchive);
const {initialisationPlan}=require('@laoban/init');
const destination=fileURLToPath(new URL('../../modules/capabilities/node-init/dist/demos',import.meta.url));
const source=directoryDemoSource(fileURLToPath(new URL('../../demos/',import.meta.url)),fileURLToPath(new URL('../../',import.meta.url)));
const names=await packCatalogue(source,destination,{valueOrThrow,encodeArchive,initialisationPlan,digest});
if(!process.argv.includes('--quiet'))console.log('Packaged demos: '+names.join(', '));
