import { spawn } from 'node:child_process';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { calloutTitlePrompt, validateGeneratedCalloutTitle, type CalloutTitleInput } from './claudian-title';

export interface CodexTitleOptions { model?: string; cliPath?: string; environmentVariables?: string }

const proxyNames = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'WSS_PROXY'];

function codexEnvironment(configured: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const name of ['HOME', 'USERPROFILE', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'USER', 'LOGNAME',
    'LANG', 'LC_ALL', 'CODEX_HOME', 'SSL_CERT_FILE', 'SSL_CERT_DIR', ...proxyNames]) {
    if (process.env[name] !== undefined) environment[name] = process.env[name];
  }
  environment.PATH = [process.env.PATH ?? process.env.Path, join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
    .filter(Boolean).join(delimiter);
  for (const line of configured.split(/\r?\n/)) {
    const setting = /^\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!setting) continue;
    const [, name, value] = setting;
    if (name === 'CODEX_HOME' || proxyNames.includes(name)) environment[name] = value.replace(/^(["'])(.*)\1$/, '$2');
  }
  return environment;
}

export async function requestCodexCalloutTitle(input: CalloutTitleInput, options: CodexTitleOptions, signal: AbortSignal): Promise<string> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  requestSignal.throwIfAborted();
  const directory = await mkdtemp(join(tmpdir(), 'note-digest-title-'));
  const model = options.model?.replace(/^openai-codex\//, '');
  const args = ['exec', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
    '--sandbox', 'read-only', '--disable', 'hooks', '--disable', 'shell_tool',
    '-c', 'approval_policy="never"', '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0',
    '-c', 'model_reasoning_effort="low"'];
  if (model && /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(model)) args.push('--model', model);
  args.push('-');

  try {
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(options.cliPath?.trim() || 'codex', args, {
        cwd: directory,
        env: codexEnvironment(options.environmentVariables ?? ''),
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
