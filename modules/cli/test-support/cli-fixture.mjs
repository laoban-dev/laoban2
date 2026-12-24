// Shared fixtures for the cli integration test files.
import {createRequire} from 'node:module';
import { fileURLToPath } from "node:url";

const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];

export {sourcePreload};
