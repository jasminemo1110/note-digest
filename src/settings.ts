import { App, Notice, PluginSettingTab, SecretComponent, Setting } from 'obsidian';
import type NoteDigestPlugin from './main';
export class DigestSettings extends PluginSettingTab {
  constructor(app: App, private plugin: NoteDigestPlugin) { super(app, plugin); }
  display(): void {
    this.containerEl.empty();
    this.containerEl.createEl('h2', { text: 'Note Digest' });
    this.containerEl.createEl('p', { text: '英文 → 中文。可在这里管理 DeepSeek 密钥、Claudian 批注标题和本机缓存。' });
    new Setting(this.containerEl).setName('DeepSeek API Key').setDesc('使用 Obsidian SecretStorage；插件只保存密钥名称。')
      .addComponent(el => new SecretComponent(this.app, el).setValue(this.plugin.secretName).onChange(async value => {
        await this.plugin.collection.setSecretName(value ?? '');
      }));
    for (const [provider, name, description] of [
      ['codex', '用 Claudian 会话的 Codex 模型生成批注标题', '保存 Codex 会话的回复时，本机 Codex 使用该会话当前选中的模型，根据这轮可见的提问和回答单独拟标题。'],
      ['deepSeek', '用 DeepSeek 作为批注标题备选', 'Codex 起标题失败或未启用时，把这轮可见的提问和回答发送到 DeepSeek，使用上面选中的密钥。'],
    ] as const) {
      new Setting(this.containerEl).setName(name).setDesc(description)
        .addToggle(toggle => toggle.setValue(this.plugin.collection.calloutTitles[provider]).onChange(async enabled => {
          try { await this.plugin.collection.setCalloutTitleProvider(provider, enabled); }
          catch {
            toggle.setValue(this.plugin.collection.calloutTitles[provider]);
            new Notice('无法保存批注标题设置。');
          }
        }));
    }
    new Setting(this.containerEl).setName('在本机保留 Digest 结果')
      .setDesc('在此设备重启 Obsidian 后复用当前仓库的摘要、翻译和语境解释。关闭时清除本机缓存，本次运行仍可复用。')
      .addToggle(toggle => toggle.setValue(this.plugin.resultCache.persistent).onChange(enabled => {
        try { this.plugin.resultCache.setPersistent(enabled); }
        catch {
          toggle.setValue(this.plugin.resultCache.persistent);
          new Notice('无法更改本机缓存设置。');
        }
      }));
  }
}
