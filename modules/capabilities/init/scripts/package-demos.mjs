// Build-time tool: execute current sources even when dependency dist directories are absent.
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {packCatalogue} from './pack-catalogue.mjs';
const require=createRequire(import.meta.url);
const {valueOrThrow}=require('@laoban/errors');
const {encodeArchive}=require('@laoban/zip-io');
const {directoryDemoSource,digest}=require('../src/local');
const {initialisationPlan}=require('../src/index');
const destination=fileURLToPath(new URL('../dist/demos',import.meta.url));
const source=directoryDemoSource(fileURLToPath(new URL('../../../../demos/',import.meta.url)));
const names=await packCatalogue(source,destination,{valueOrThrow,encodeArchive,initialisationPlan,digest});
if(!process.argv.includes('--quiet'))console.log('Packaged demos: '+names.join(', '));
