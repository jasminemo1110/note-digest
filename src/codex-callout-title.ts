import { spawn } from 'node:child_process';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { ClaudianPlugin } from './claudian-draft';
import { calloutTitlePrompt, validateGeneratedCalloutTitle, type CalloutTitleInput } from './claudian-title';

const proxyNames = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'WSS_PROXY'];

// Claudian owns the device ID and PATH lookup. Never pick another device's executable.
async function codexCommand(plugin: ClaudianPlugin, signal: AbortSignal): Promise<string> {
  const host = plugin.providerHost;
  if (!host?.getResolvedProviderCliPath) {
    const legacy = plugin.settings?.providerConfigs?.codex;
    if (legacy?.cliPath?.trim()) return legacy.cliPath.trim();
    if (!Object.keys(legacy?.cliPathsByHost ?? {}).length) return 'codex';
    throw new Error('无法确认当前设备的 Codex 路径。');
  }
  // The same deadline covers provider initialization and the title request.
  let abort: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, {once:true});
  });
  try {
    const command = await Promise.race([host.getResolvedProviderCliPath('codex'), cancelled]);
    if (!command?.trim()) throw new Error('Claudian 未找到可用的 Codex。');
    return command.trim();
  } finally {
    signal.removeEventListener('abort', abort!);
  }
}

function codexEnvironment(plugin: ClaudianPlugin): NodeJS.ProcessEnv {
  const host = plugin.providerHost;
  const configured = [
    host?.getEnvironmentVariablesForScope?.('shared') ?? plugin.settings?.sharedEnvironmentVariables,
    host?.getEnvironmentVariablesForScope?.('provider:codex') ?? plugin.settings?.providerConfigs?.codex?.environmentVariables,
  ].join('\n');
  const environment: NodeJS.ProcessEnv = {};
  for (const name of ['HOME', 'USERPROFILE', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'USER', 'LOGNAME',
    'LANG', 'LC_ALL', 'CODEX_HOME', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
    if (process.env[name] !== undefined) environment[name] = process.env[name];
  }
  for (const name of proxyNames) {
    const inherited = process.env[name] ?? process.env[name.toLowerCase()];
    if (inherited !== undefined) environment[name] = inherited;
  }
  environment.PATH = [process.env.PATH ?? process.env.Path, join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
    .filter(Boolean).join(delimiter);
  for (const line of configured.split(/\r?\n/)) {
    const setting = /^\s*(?:export\s+)?([A-Za-z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!setting) continue;
    const [, name, value] = setting;
    if (name === 'CODEX_HOME' || proxyNames.includes(name.toUpperCase())) {
      environment[name.toUpperCase()] = value.replace(/^(["'])(.*)\1$/, '$2');
    }
  }
  for (const name of proxyNames) {
    if (environment[name] !== undefined) environment[name.toLowerCase()] = environment[name];
  }
  return environment;
}

export async function requestCodexCalloutTitle(input: CalloutTitleInput, plugin: ClaudianPlugin,
    selectedModel: string | undefined, signal: AbortSignal): Promise<string> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  requestSignal.throwIfAborted();
  const command = await codexCommand(plugin, requestSignal);
  requestSignal.throwIfAborted();
  const env = codexEnvironment(plugin);
  const directory = await mkdtemp(join(tmpdir(), 'note-digest-title-'));
  const model = selectedModel?.replace(/^openai-codex\//, '');
  const args = ['exec', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
    '--sandbox', 'read-only', '--disable', 'hooks', '--disable', 'shell_tool',
    '-c', 'approval_policy="never"', '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0',
    '-c', 'model_reasoning_effort="low"'];
  if (model && /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(model)) args.push('--model', model);
  args.push('-');

  try {
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: directory,
        env,
        signal: requestSignal,
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        if (stdout.length + chunk.length > 8192) {
          child.kill();
          reject(new Error('Codex 批注标题过长。'));
        } else stdout += chunk;
      });
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve(stdout) : reject(new Error('Codex 批注标题请求失败。')));
      child.stdin.on('error', reject);
      child.stdin.end(`${calloutTitlePrompt(input.mode)}\n\n${JSON.stringify(input)}`);
    });
    requestSignal.throwIfAborted();
    return validateGeneratedCalloutTitle(JSON.parse(output), input);
  } finally {
    await rmdir(directory).catch(() => undefined);
  }
}
