import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ClaudianPlugin } from '../src/claudian-draft';
import { resolveCalloutTitle, type CalloutTitleInput } from '../src/claudian-title';
import { requestCodexCalloutTitle } from '../src/codex-callout-title';

const input: CalloutTitleInput = {mode:'exchange', question:'Which word?', answer:'Use a noun.'};
const model = 'openai-codex/test-model';

// A real child process, but no model call, shell parsing, login or network access.
async function executable(t: TestContext, label: string) {
  const directory = await mkdtemp(join(tmpdir(), 'test title '));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const path = join(directory, 'test codex');
  await writeFile(path, `#!${process.execPath}
const args = process.argv.slice(2);
const env = process.env;
if (args[0] !== 'exec' || !args.includes('--ephemeral') || !args.includes('--ignore-user-config') ||
    args[args.indexOf('--model') + 1] !== 'test-model' || env.UNRELATED_PRIVATE_SETTING ||
    env.OPENAI_API_KEY || env.PATH === 'discard-me' || env.HTTPS_PROXY !== env.https_proxy) process.exit(1);
const text = require('node:fs').readFileSync(0, 'utf8');
const data = JSON.parse(text.split('\\n').at(-1));
if (data.answer !== 'Use a noun.') process.exit(2);
console.log(JSON.stringify({title:['${label}', data.mode, env.HTTPS_PROXY, env.CODEX_HOME].join(' ')}));
`, {mode:0o700});
  return path;
}

test('both title modes resolve the current device and scoped proxy again on each save', {skip:process.platform === 'win32'}, async t => {
  const first = await executable(t, 'first');
  const second = await executable(t, 'second');
  let current = first;
  const plugin: ClaudianPlugin = {
    settings:{providerConfigs:{codex:{cliPath:'stale', cliPathsByHost:{other:'wrong machine'}, environmentVariables:'HTTPS_PROXY=stale'}}},
    providerHost:{
      async getResolvedProviderCliPath(provider) {
        assert.equal(this, plugin.providerHost);
        assert.equal(provider, 'codex');
        return current;
      },
      getEnvironmentVariablesForScope(scope) {
        if (scope === 'shared') return 'HTTPS_PROXY=shared\nCODEX_HOME="test home"\nUNRELATED_PRIVATE_SETTING=excluded';
        assert.equal(scope, 'provider:codex');
        return current === first ? "export https_proxy='specific'\nPATH=discard-me\nOPENAI_API_KEY=excluded" : '';
      },
    },
  };
  const signal = new AbortController().signal;
  assert.equal(await requestCodexCalloutTitle(input, plugin, model, signal), 'first exchange specific test home');
  current = second;
  assert.equal(await requestCodexCalloutTitle({...input,mode:'answer'}, plugin, model, signal), 'second answer shared test home');
});

test('legacy Claudian can still supply a CLI and title settings', {skip:process.platform === 'win32'}, async t => {
  const cliPath = await executable(t, 'legacy');
  const plugin = {settings:{sharedEnvironmentVariables:'CODEX_HOME=legacy-home',
    providerConfigs:{codex:{cliPath,environmentVariables:'HTTPS_PROXY=legacy-proxy'}}}};
  assert.equal(await requestCodexCalloutTitle(input, plugin, model, new AbortController().signal),
    'legacy exchange legacy-proxy legacy-home');
});

test('an unavailable runtime never silently switches CLI and leaves title fallback available', async () => {
  const settings = {providerConfigs:{codex:{cliPathsByHost:{other:'another device'}}}};
  const signal = new AbortController().signal;
  await assert.rejects(requestCodexCalloutTitle(input, {settings}, model, signal), /当前设备/);
  const missing = {providerHost:{getResolvedProviderCliPath:async () => null}};
  await assert.rejects(requestCodexCalloutTitle(input, missing, model, signal), /未找到/);
  const failing = {providerHost:{getResolvedProviderCliPath:async () => { throw new Error('unavailable'); }}};
  const request = () => requestCodexCalloutTitle(input, failing, model, signal);
  assert.deepEqual(await resolveCalloutTitle(input, request), {});
  assert.deepEqual(await resolveCalloutTitle(input, request, async () => '备选标题'), {provider:'DeepSeek', title:'备选标题'});
});

test('aborting during Claudian initialization stops the request before spawn', async () => {
  const controller = new AbortController();
  const plugin = {providerHost:{getResolvedProviderCliPath:() => new Promise<string>(() => {})}};
  const pending = requestCodexCalloutTitle(input, plugin, model, controller.signal);
  controller.abort();
  await assert.rejects(pending, {name:'AbortError'});
});
