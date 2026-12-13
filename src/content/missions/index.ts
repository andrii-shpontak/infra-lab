import type { Mission } from '../../engine/missions/types';
import { acme } from './acme';
import { awsStyle } from './awsStyle';
import { backupsThatSurvive } from './backupsThatSurvive';
import { chaos } from './chaos';
import { cloudflareFront } from './cloudflareFront';
import { databaseHoles } from './databaseHoles';
import { debugFromTerminal } from './debugFromTerminal';
import { diskFull } from './diskFull';
import { dockerUfw } from './dockerUfw';
import { firstDeploy } from './firstDeploy';
import { kubernetes } from './kubernetes';
import { localhostTrap } from './localhostTrap';
import { networkPolicy } from './networkPolicy';
import { outOfMemory } from './outOfMemory';
import { reverseProxy } from './reverseProxy';
import { scaling } from './scaling';
import { staging } from './staging';
import { twoMachines } from './twoMachines';
import { zeroDowntime } from './zeroDowntime';
import { zeroOpenPorts } from './zeroOpenPorts';

export const MISSIONS: readonly Mission[] = [
  firstDeploy,
  localhostTrap,
  reverseProxy,
  databaseHoles,
  dockerUfw,
  staging,
  twoMachines,
  cloudflareFront,
  scaling,
  zeroDowntime,
  chaos,
  awsStyle,
  zeroOpenPorts,
  kubernetes,
  networkPolicy,
  debugFromTerminal,
  acme,
  outOfMemory,
  diskFull,
  backupsThatSurvive,
];
