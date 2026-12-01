import { App, Notice, PluginSettingTab, SecretComponent, SettingGroup } from 'obsidian';
import type NoteDigestPlugin from './main';
export class DigestSettings extends PluginSettingTab {
  constructor(app: App, private plugin: NoteDigestPlugin) { super(app, plugin); }
  display(): void {
    this.containerEl.empty();
    this.containerEl.createEl('h2', { text: 'Note Digest' });
    this.containerEl.createEl('p', { text: '为英文笔记提供中文翻译、语境解释和摘要。安装 Claudian 后，也可把问答存为批注。' });

    new SettingGroup(this.containerEl).setHeading('AI 服务').addSetting(setting => {
      setting.setName('DeepSeek API Key')
        .setDesc('用于翻译、语境解释、摘要和批注标题备选。请从 Obsidian 密钥链选择 DeepSeek 密钥。接入其他服务需 fork 项目并调整 API 地址、模型与鉴权配置。')
        .addComponent(el => new SecretComponent(this.app, el).setValue(this.plugin.secretName).onChange(async value => {
          await this.plugin.collection.setSecretName(value ?? '');
        }));
    });

    const calloutTitles = new SettingGroup(this.containerEl).setHeading('批注标题');
    for (const [provider, name, description] of [
      ['deepSeek', '用 DeepSeek API Key 生成批注标题（备选）', '默认关闭。会话模型无法生成标题时，使用上方密钥，把这轮可见的提问和回答发送给 DeepSeek 拟标题。'],
      ['codex', '用 Claudian 会话模型生成批注标题', '默认开启。当前支持 Codex，沿用会话选中的模型单独拟标题。使用 Claude Code 等其他提供商时，可 fork 项目另行接入。'],
    ] as const) {
      calloutTitles.addSetting(setting => {
        setting.setName(name).setDesc(description)
          .addToggle(toggle => toggle.setValue(this.plugin.collection.calloutTitles[provider]).onChange(async enabled => {
            try { await this.plugin.collection.setCalloutTitleProvider(provider, enabled); }
            catch {
              toggle.setValue(this.plugin.collection.calloutTitles[provider]);
              new Notice('无法保存批注标题设置。');
            }
          }));
      });
    }

    new SettingGroup(this.containerEl).setHeading('本机缓存').addSetting(setting => {
      setting.setName('在本机保留 Digest 结果')
        .setDesc('默认开启。在此设备重启 Obsidian 后复用当前仓库的摘要、翻译和语境解释。关闭时清除本机缓存，本次运行仍可复用。')
        .addToggle(toggle => toggle.setValue(this.plugin.resultCache.persistent).onChange(enabled => {
          try { this.plugin.resultCache.setPersistent(enabled); }
          catch {
            toggle.setValue(this.plugin.resultCache.persistent);
            new Notice('无法更改本机缓存设置。');
          }
        }));
    });
  }
}
