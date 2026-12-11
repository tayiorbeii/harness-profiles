import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fail } from './manifest.js';
import { apply, withLock, viewLocation } from './views.js';

const platformNames = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'TERM', 'COLORTERM', 'LANG', 'LC_ALL', 'NO_COLOR'];
export function childEnvironment(p, source = process.env) {
  const env = {};
  for (const name of [...platformNames, ...p.environment.inheritedNames]) if (source[name] !== undefined) env[name] = source[name];
  env[p.environment.rootVariable] = p.privateRoot;
  if (p.agent === 'pi') { env.PI_OFFLINE = '1'; env.PI_TELEMETRY = '0'; }
  return env;
}
export function validateForwarded(agent, args) {
  if (!Array.isArray(args) || args.some(a => typeof a !== 'string' || a.includes('\0'))) fail('native arguments must be literal strings');
  if (agent !== 'pi') {
    if (!['claude', 'codex'].includes(agent)) fail(`${agent}: launch unsupported`);
    const valued = new Set(agent === 'claude' ? ['--model', '--output-format', '--input-format'] : ['--model', '-m', '--sandbox']);
    const flags = new Set(agent === 'claude' ? ['--print', '-p', '--verbose'] : ['--json']);
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--') break;
      if (valued.has(args[i])) { if (!args[++i] || args[i].startsWith('-')) fail('missing native option value'); continue; }
      if (args[i].startsWith('-') && !flags.has(args[i])) fail(`conflicting or unsupported ${agent} flag: ${args[i].split('=')[0]}`);
      if (['resume', 'login', 'logout', 'mcp', 'update', 'install', 'app-server'].includes(args[i])) fail('only fresh interactive/exec launches supported');
    }
    return;
  }
  const valued = new Set(['--model', '--provider', '--thinking', '--models', '--tools', '-t', '--exclude-tools', '-xt', '--mode', '--name', '-n']);
  const flags = new Set(['--print', '-p', '--verbose', '--no-session', '--offline', '--help', '-h', '--version', '-v']);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (!arg.startsWith('-')) {
      if (['install', 'remove', 'uninstall', 'update', 'config', 'auth', 'mcp'].includes(arg)) fail('native subcommands are not curated fresh launches');
      continue;
    }
    if (valued.has(arg)) { if (!args[++i] || args[i].startsWith('-')) fail(`missing native option value: ${arg}`); continue; }
    if (!flags.has(arg)) fail(`conflicting or unsupported native flag: ${arg.split('=')[0]}; curated discovery/root/resume overrides are forbidden`);
  }
}
export function nativeInvocation(p, generation, forwarded = [], platform = process.platform) {
  validateForwarded(p.agent, forwarded);
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(p.executable)) fail('Windows shell shim unsupported without shell expansion; bind node.exe with native CLI .js in prefixArgs');
  let args;
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const reference = `Operator-selected skill references (not a security boundary or native discovery allowlist): ${p.selected.map(s => JSON.stringify(paths.join(generation, 'skills', s.id, 'SKILL.md'))).join(', ')}. Read these when relevant. Ambient native skills may remain available.`;
  if (p.agent === 'pi') {
    args = ['--no-skills', '--no-extensions', '--no-mcp', '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve'];
    for (const skill of p.selected) args.push('--skill', paths.join(generation, 'skills', skill.id));
  } else if (p.agent === 'claude') {
    args = ['--settings', paths.join(generation, 'settings.json'), '--setting-sources', 'user', '--append-system-prompt', reference];
  } else if (p.agent === 'codex') {
    args = ['-c', `developer_instructions=${JSON.stringify(reference)}`];
  } else fail(`${p.agent}: native invocation unsupported`);
  return { executable: p.executable, args: [...p.prefixArgs, ...args, ...forwarded], cwd: p.cwd };
}
export async function launch(p, forwarded = [], options = {}) {
  validateForwarded(p.agent, forwarded);
  const applied = apply(p);
  return withLock(p, () => {
    const receipt = JSON.parse(fs.readFileSync(path.join(viewLocation(p), 'receipt.json'), 'utf8'));
    if (receipt.current !== p.id) fail('selection changed before launch; retry with fresh plan');
    const invocation = nativeInvocation(p, applied.generation, forwarded);
    return new Promise((resolve, reject) => {
      const child = spawn(invocation.executable, invocation.args, { cwd: invocation.cwd, env: childEnvironment(p), stdio: options.stdio ?? 'inherit', shell: false });
      const handlers = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => [signal, () => child.kill(signal)]));
      for (const [signal, handler] of handlers) process.on(signal, handler);
      const clean = () => { for (const [signal, handler] of handlers) process.removeListener(signal, handler); };
      child.once('error', error => { clean(); reject(new Error(`native launch failed: ${error.code ?? 'unknown error'}`)); });
      child.once('exit', (code, signal) => { clean(); resolve({ code, signal }); });
      options.onChild?.(child);
    });
  });
}
