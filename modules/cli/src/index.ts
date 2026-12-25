#!/usr/bin/env node
import {runNodeCli} from '@laoban/cli-commander';
import {runLaoban} from './launcher';

runNodeCli(runLaoban);
