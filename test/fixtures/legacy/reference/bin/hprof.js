#!/usr/bin/env node
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initialize, loadManifest, inventory, resolve, plan, viewContext, apply, remove, recover, rollback, launch, instructions, harnessDescriptor, inspectPi, editGuidance, trial } from '../src/index.js';

export async function main(argv = process.argv.slice(2)) {
  const command = argv.shift();
  if (!command || command === 'help' || command === '--help') {
    console.log('hprof init <manifest> <state-root> <cwd>\nhprof validate|list <manifest>\nhprof resolve <manifest> <profile>\nhprof plan|apply|remove|recover|rollback <manifest> <profile> [agent] [strict|degraded|describe]\nhprof run <manifest> <profile> <agent> <strict|degraded> -- [native argv...]\nhprof instructions <manifest> (stdout only)\nhprof harness <manifest> <profile> <agent> <mode> <orca|herdr|t3> [interactive|rpc|json]\nhprof inspect-pi <manifest> <explicit-profile-path>\nhprof guidance <manifest> <profile>\nhprof trial <manifest> <profile> <source> <draft-relative-path> -- [Pi argv...]');
    return;
  }
  const [file, profile, cwd] = argv;
  let result;
  if (command === 'init') { if (argv.length !== 3) throw new Error('init requires manifest state-root cwd'); result = initialize(file, profile, cwd); }
  else {
    if (!file) throw new Error('manifest path required');
    const manifest = loadManifest(file);
    if (command === 'instructions') { if (argv.length !== 1) throw new Error('instructions exports to stdout only; never overwrites instruction files'); console.log(instructions(manifest)); return; }
    if (command === 'validate') { for (const id of Object.keys(manifest.data.profiles)) resolve(manifest, id); result = { valid: true }; }
    else if (command === 'list') result = inventory(manifest);
    else if (command === 'resolve') result = resolve(manifest, profile);
    else if (command === 'plan') result = plan(manifest, profile, argv[2], argv[3]);
    else if (command === 'harness') result = harnessDescriptor(manifest, profile, argv[2], argv[3], argv[4], argv[5]);
    else if (command === 'inspect-pi') result = inspectPi(manifest, profile);
    else if (command === 'guidance') result = editGuidance(manifest, profile);
    else if (command === 'trial') {
      if (argv[4] !== '--') throw new Error('trial requires manifest profile source draft-path -- native-argv');
      const status = await trial(manifest, profile, argv[2], argv[3], argv.slice(5));
      if (status.cleanup !== 'owned resources removed') console.error(`hprof: ${status.cleanup}`);
      if (status.signal) { process.kill(process.pid, status.signal); return; }
      process.exitCode = status.code ?? 1; return;
    }
    else if (command === 'run') {
      if (argv[4] !== '--') throw new Error('run requires manifest profile agent mode -- native-argv');
      const status = await launch(plan(manifest, profile, argv[2], argv[3]), argv.slice(5));
      if (status.signal) { process.kill(process.pid, status.signal); return; }
      process.exitCode = status.code ?? 1; return;
    }
    else if (command === 'apply') result = apply(plan(manifest, profile, argv[2], argv[3]));
    else if (['remove', 'recover', 'rollback'].includes(command)) result = ({ remove, recover, rollback })[command](viewContext(manifest, profile, argv[2]));
    else throw new Error(`unknown command: ${command}`);
  }
  console.log(JSON.stringify(result, null, 2));
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`hprof: ${error.message}`); process.exitCode = 1; });
}
