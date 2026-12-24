/** T3's Antigravity driver supplies ACP args and a private GEMINI_HOME; retain both. */
export const renderT3AgyShim = (binary: string, name: string, agentFile: string, hookDir?: string): string => {
  const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`
  return `#!/bin/sh
set -eu
if [ "\${1:-}" = acp ]; then
  for argument do
    case "$argument" in --help|-h) exec ${quote(binary)} "$@" ;; esac
  done
  agent_name=${quote(name)}
  agent_file=${quote(agentFile)}
  fail() { printf '%s\\n' 'hprof agy: missing profile root/agent or conflicting native agent; no session started' >&2; exit 1; }
  gemini_home=\${GEMINI_HOME:-}
  previous=
  for argument do
    case "$previous" in --gemini-dir|--gemini_dir) gemini_home=$argument ;; esac
    case "$argument" in --gemini-dir=*|--gemini_dir=*) gemini_home=\${argument#*=} ;; esac
    previous=$argument
  done
  case "$gemini_home" in /*) ;; *) fail ;; esac
  [ -f "$agent_file" ] || fail
  directory="$gemini_home/config/agents"
  target="$directory/$agent_name.md"
  mkdir -p "$directory"
  if [ -L "$target" ]; then
    [ "$(readlink "$target")" = "$agent_file" ] || fail
  elif [ -e "$target" ]; then
    fail
  else
    ln -s "$agent_file" "$target"
  fi
${hookDir === undefined ? "" : `  [ -f ${quote(`${hookDir}/.agents/hooks.json`)} ] || fail
`}  exec ${quote(binary)} "$@" --agent "$agent_name"${hookDir === undefined ? "" : ` --add-dir ${quote(hookDir)}`}
fi
exec ${quote(binary)} "$@"
`
}
