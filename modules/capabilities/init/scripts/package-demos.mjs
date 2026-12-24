// Release build only: package live demo sources with the compiled libraries.
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {packCatalogue} from './pack-catalogue.mjs';
const require=createRequire(import.meta.url);
const {valueOrThrow}=require('@laoban/errors');
const {encodeArchive}=require('@laoban/zip-io');
const {directoryDemoSource,embeddedCatalogueDirectory,digest}=require('../dist/local.js');
const {initialisationPlan}=require('../dist/index.js');
const source=directoryDemoSource(fileURLToPath(new URL('../../../../demos/',import.meta.url)));
const names=await packCatalogue(source,embeddedCatalogueDirectory,{valueOrThrow,encodeArchive,initialisationPlan,digest});
if(!process.argv.includes('--quiet'))console.log('Packaged demos: '+names.join(', '));
