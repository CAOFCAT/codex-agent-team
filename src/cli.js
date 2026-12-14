#!/usr/bin/env node
import { main } from '../skills/agent-team/scripts/index.js';

main(process.argv.slice(2)).catch((error) => {
  console.error('agent-team: ' + error.message);
  process.exitCode = 1;
});
