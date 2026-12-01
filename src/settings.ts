import { App, Notice, PluginSettingTab, SecretComponent, SettingGroup } from 'obsidian';
import type NoteDigestPlugin from './main';

function describedGroup(container: HTMLElement, name: string, description: string): SettingGroup {
  const group = new SettingGroup(container).setHeading(name);
  group.listEl.before(container.createDiv({cls: 'setting-item-description', text: description}));
  return group;
}

export class DigestSettings extends PluginSettingTab {
  constructor(app: App, private plugin: NoteDigestPlugin) { super(app, plugin); }
  display(): void {
    this.containerEl.empty();
    this.containerEl.createEl('h2', { text: 'Note Digest' });
    this.containerEl.createEl('p', { text: '在 Obsidian 中阅读英文笔记并记录学习内容。' });

    describedGroup(this.containerEl, 'AI 服务', '配置 API Key 后，可调用模型结合原文语境翻译和讲解所选内容，也可生成文章摘要。').addSetting(setting => {
      setting.setName('DeepSeek API Key')
        .setDesc('请从 Obsidian 密钥链选择 DeepSeek 密钥。此密钥也用于批注标题备选。接入其他服务需 fork 项目并调整 API 地址、模型与鉴权配置。')
        .addComponent(el => new SecretComponent(this.app, el).setValue(this.plugin.secretName).onChange(async value => {
          await this.plugin.collection.setSecretName(value ?? '');
        }));
    });

    const calloutTitles = describedGroup(this.containerEl, '批注标题',
      '用 Claudian 问答时，可把整轮问答或单独的答案存为笔记批注。这里可以选择批注标题的生成方式。');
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

    describedGroup(this.containerEl, '本机缓存',
      '在这台设备上保留当前仓库的摘要、翻译和语境解释，重启 Obsidian 后也能复用。').addSetting(setting => {
      setting.setName('在本机保留 Digest 结果')
        .setDesc('默认开启。关闭时清除本机缓存，本次运行仍可复用。')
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
