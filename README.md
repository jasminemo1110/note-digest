# Note Digest

**在 Obsidian 原文旁读懂英文，留下语境中的词语和金句。**

Note Digest 是一款独立的 Obsidian 桌面插件。打开仓库里的英文 Markdown 文章，就可以在右侧栏看简体中文翻译和全文摘要，结合上下文理解用法，把单词、表达和金句存到原文的学习区或独立学习笔记里。

## 安装

需要 **Obsidian 桌面版 1.11.5 或更新版本**。

本页介绍当前源码中的功能。从 Releases 安装时，以对应版本的更新说明为准。 [最新正式发布](https://github.com/jasminemo1110/note-digest/releases/latest)

### 让 AI Agent 帮你安装

把下面这段话交给能操作本地文件的 AI Agent（例如 Codex 或 Claude Code），让它下载并安装插件。

```text
请帮我安装这个 Obsidian 插件：
https://github.com/jasminemo1110/note-digest

先询问我要安装到哪个 Obsidian 仓库，并确认它的本地路径。
打开 GitHub Releases 列表，选择最新正式版。若只有预发行版（Pre-release），选择最新预发行版。
从同一个版本的 Assets 下载 main.js、manifest.json 和 styles.css。
如果使用 GitHub CLI 下载，请明确指定版本标签。
检查 manifest.json 的版本，将三个文件复制到该仓库的
.obsidian/plugins/note-digest/ 目录，并告诉我如何在 Obsidian 中启用插件。
如果已有旧版，只更新这三个文件，保留 data.json、现有笔记和其他设置。
不要读取、索取或修改 API Key；密钥由我自己在 Obsidian 界面配置。
```

### 从 GitHub Releases 下载安装

1. 打开 [GitHub Releases](https://github.com/jasminemo1110/note-digest/releases)，选中要安装的版本，从其 **Assets** 下载 `main.js`、`manifest.json` 和 `styles.css`。
2. 在目标 Obsidian 仓库中创建 `.obsidian/plugins/note-digest/`，把三个文件放进去。`.obsidian` 是隐藏目录。
3. 在 Obsidian 的 **设置 → 第三方插件 / 社区插件** 中允许使用社区插件，找到并启用 **Note Digest**。如果列表未刷新，重启 Obsidian。
4. 要使用翻译、语境解释或摘要，请按下方步骤[配置 DeepSeek API Key](#配置-deepseek-api-key)。

更新已有安装时，先禁用 Note Digest，下载新版本的三个文件并替换旧文件，保留存有设置和收藏记录的 `data.json`，然后重新启用插件。

### 从源码构建

需要 **Node.js 20+（含 npm）** 和 Git。

```bash
git clone https://github.com/jasminemo1110/note-digest.git
cd note-digest
npm ci
npm test
npm run build
```

构建通过后，把项目根目录的 `main.js`、`manifest.json` 和 `styles.css` 放进目标仓库的 `.obsidian/plugins/note-digest/`，然后按上面的步骤启用插件。

## 配置 DeepSeek API Key

Note Digest 的翻译、语境解释和摘要使用 DeepSeek。启用 DeepSeek 批注标题备选时，也使用同一密钥。请在 DeepSeek 平台查看账户额度与用量。

1. 登录 [DeepSeek 开放平台的 API Keys 页面](https://platform.deepseek.com/api_keys)，创建一个 API Key。可参考 [DeepSeek 官方 API 文档](https://api-docs.deepseek.com/api/deepseek-api/)。
2. 打开 Obsidian **设置 → Keychain（密钥链）**，新增一条密钥，取一个方便识别的名称，例如 `deepseek`，将 API Key 填入密钥值并保存。
3. 打开 **设置 → Note Digest → AI 服务**，在 **DeepSeek API Key** 一项中选择刚才保存的密钥。旧版本可直接在 Note Digest 设置中找到这个选项。密钥值由 Obsidian 的 SecretStorage 保存。
4. 打开一篇英文文章，选中一个词并点击 **Digest**。右侧出现中文翻译后，就可以继续点击**语境解释**。

如果提示缺少密钥，请检查 Note Digest 中选中的密钥。遇到权限或额度问题时，请在 DeepSeek 平台检查账户和用量。

## 为什么做 Note Digest？

已经存在 Obsidian 里的文章，可以在阅读时直接变成学习材料。遇到生词，先看看它在这句话里怎么用。值得复习的内容连同原句一起留下，下次重读时还能回到当时的语境。

## 使用方法

### 查词、看解释和插入译文

1. 选中一个词、短语或短句，点浮动的 **Digest**，或在阅读视图按 `D`。右侧栏也可直接切换 **翻译** 和 **语境解释**。
2. **翻译**结合上下文处理选中的内容。单词卡显示原词、英美音标和当前含义。音标和含义可分别添加到词后的括号中，也可分别撤销。短语和句子的译文可插到原文下方或放在选区后的括号里。插入后可以直接继续查看同一选区的语境解释。
3. **语境解释**提供词头、音标、当前含义、用法和中英例句，按需补充常用义和同族词。遇到不自然或错误的表达时给出原因和建议，语境不足时会标出不确定性。能从原句核对到搭配时，可用 **本句表达 → 收藏此表达** 单独保存。

超过 400 字符或跨空行的选区会先显示操作栏，点 **翻译** 直接翻译选区，或点 **Digest 选中段落** 查看摘要。在 Markdown 表格的单个单元格内选词时，使用该单元格的语境。

### 在结果里继续查词

从 **0.3.49** 起，可在 Note Digest 的译文、解释、例句或摘要里划选英文，再点 **Digest** 或按 `D`。这次查询使用选词所在的句段作为语境。可以继续查看解释，或点 **收藏到单词笔记**，把这条语境和解释存入该词头的笔记。Obsidian 其他侧栏中的可选英文也可以用同样的入口查询。

**0.3.50** 起，连续查词后可以点 **← 返回上一条**。**0.3.51** 起，可以用旁边的 **→** 重新前进。两种操作都会恢复该条结果的滚动位置。

### 收藏单词、表达和金句

- **分类**。语境解释中，单词默认保存完整解释，短语和句子默认保存为表达。翻译默认保存为金句与译文，也可改选表达。
- **位置**。能确认原文位置时，默认选「末尾及独立笔记」，也可以只保存到一处。选区无法定位时，可保存到独立学习笔记。误存后一键撤销本次新增的卡片。
- **回看与清理**。在「本文收藏」查看单词、表达和金句并定位原文。可整理旧版卡片，也可按卡片取消高亮并删除对应的学习记录。部分删除失败时可重试。

独立单词笔记放在 `Digest/单词学习/`，独立表达笔记在 `Digest/表达学习/`，金句在 `Digest/文章学习/` 按文章汇总。同一词头可汇总跨文章的多条语境，并提供返回原文的链接。要整理使用旧版结构的词卡，可从命令面板运行「将旧独立学习笔记拆为单词笔记」。

启用 Obsidian 的 Bases 核心插件，将 [单词表模板](examples/Note%20Digest%20单词表.base) 放进仓库的 `Digest/` 目录，即可在同一张表查看独立单词和表达笔记。表内显示词性、音标、常用义和同族词，并链接到已收藏的同族词笔记。已有词卡可运行「Note Digest：更新旧单词笔记的同族词列」。

### 快捷键与入口

| 操作 | 入口 |
| --- | --- |
| 翻译选中的词句 | 浮动的 Digest 按钮，或在阅读视图、侧栏选中文字后按 `D` |
| 查看完整词语解释 | 右侧栏的“语境解释” |
| 快速收藏一句话 | 阅读视图选中文字后按 `N`，翻译后默认保存到文末及独立笔记 |
| 编辑模式中使用 | 命令面板，或在 Obsidian 快捷键设置中为 Note Digest 命令指定组合键 |

在编辑器或输入框中，正常输入由 Obsidian 处理。

### 一键翻译 Markdown 文章

打开原文，在侧栏或命令面板点 **翻译全文**。无需先做摘要，侧栏会按原文顺序逐段显示中英对照。若之前生成过全文概览且缓存仍可用，可在译文顶部展开查看。需要把概览写到文首时，使用 **Digest 全文 → 添加到文首**。

正文一般在 **5,000 个英文词以内** 可以一次发起。插件先在本地计算词数和批次，把密集的短节合并发送，每篇最多 40 批。超出任一上限会先列出分篇范围，选中哪一篇就只翻译哪一篇。文末参考资料等补充内容仍可从摘要中单独翻译。

可随时 **停止翻译** 并继续，已发出的请求可能仍会完成。部分失败时可只重试失败批次。翻译结果先保留在侧栏，切换文件或修改原文后不会自动套用旧结果。

### 收起和展开译文

新插到原段下方的译文默认收起。点击「译文」查看单段，或在侧栏展开、收起本文译文。命令面板中的 **展开本文所有译文** 和 **收起本文所有译文** 可以自行绑定快捷键。操作只改变当前文章的显示，保留标题、列表、摘要和其他批注的开合状态。旧版分节译文也可开合，历史普通中文段落保持原样。

### 全文摘要与分节精读

打开 Markdown 文章后，点 Obsidian 左侧的 Note Digest 图标，再点侧栏顶部的 **Digest 全文**。也可以从命令面板运行 **Note Digest: Digest 全文**。插件优先识别 Markdown 标题和访谈问答，其余正文按段落组织。文末独立的 Notes、References、Podcast 等会列在「文末补充」，可单独定位和翻译。

每节最多 **6,000 字符**，每篇最多 **40 节**。正文超过单篇上限时，侧栏先显示本机计算的分篇方案，优先保留完整章节。某章过长时，再按子标题或段落和字数拆分。可以点「从第 1 篇开始」，用「下一篇」继续，也可以展开「查看分篇范围」直接选篇。每次只处理所打开的一篇，摘要可停止并继续。

只想总结一部分时，划选文字后点 **Digest 选中段落**。较短的选区显示概览，较长的可按节摘要，选区上限为 **12,000 字符**。

- **添加到文首**会把当前概览写在笔记属性下方。分篇概览写入时会注明篇号。
- 每节可以**定位原文**或**翻译本节**。译文页逐段显示中英对照，点**返回摘要**可回到刚才的位置。
- 点**将本节译文加入原文**，每段中文会紧跟对应的英文。点**撤销加入译文**，可一次移除这一节已核对的译文。

再次打开相同内容时，有缓存就直接复用。需要新的结果时，可点**重新生成**。

## 与其他 Obsidian 插件联动

Note Digest 可以独立使用。启用 Claudian 后，还可以把阅读中的问题接着问下去，再把值得保留的回答存进笔记。

### Claudian · 追问 Digest 结果

在 Note Digest 侧栏划选一段译文、语境解释或摘要，点击 **问 Claudian**。所选内容和对应原文会追加到 Claudian 当前对话的输入框。划选全文概览时，草稿会附上文章标题。你可以在「我的追问」下补写问题，再手动发送。

### Claudian · 把聊天问答存为批注

打开 Claudian 的主聊天面板，找到想保存的已完成回复。 [Claudian 项目](https://github.com/YishenTu/claudian)

1. 在 Markdown 文章的普通正文段落里选中原句，或在编辑模式（含实时预览）把光标放在正文段落或段间空行。
2. 在回复下方点 **将问答存为批注** 或 **仅答案存为批注**。
3. 批注默认折叠，插入选区或光标所在段落之后。光标在段间空行时，批注插入两段之间。点标题即可展开。

「将问答存为批注」的标题提炼原问题，可以用问句。「仅答案存为批注」的标题用陈述句概括答案结论。

从 **0.3.48** 起，也可以在 Note Digest 生成的独立单词或表达笔记里选中一条例句，或把光标放到正文或段间空行，再点保存。未选择位置时，批注存到词卡末尾。词卡更新时会保留批注，原例句被移除后也能在同一篇笔记里找到它。

从 **0.3.53** 起，可在 Note Digest 设置中选择如何生成批注标题。新版将这两个开关归在「批注标题」组。

- **用 DeepSeek API Key 生成批注标题（备选）**默认关闭。开启后，会话模型无法生成标题时，使用「AI 服务」中选定的 DeepSeek 密钥。
- **用 Claudian 会话模型生成批注标题**默认开启。当前支持 Codex。每次拟标题时，Note Digest 向 Claudian 查询这台设备使用的 Codex CLI，沿用它的启动路径、代理和当前会话选中的模型。更换启动脚本或代理后，无需在 Note Digest 里再设置一次。拟标题使用独立临时请求，原对话不会增加一轮。两种批注方式已在 Claudian 2.3.60 上验证。

两种模型都不可用时，插件用本地规则拟标题，仍可保存批注。想通过 fork 接入其他 Claudian 提供商，可从会话识别和标题请求入手。 [会话模型识别](src/claudian-callout.ts) · [Codex 标题请求](src/codex-callout-title.ts)

## 本机缓存与跨设备同步

- **临时结果**。翻译、解释和摘要默认按仓库保留在当前设备的本机缓存里。重启 Obsidian 后可复用。可在「设置 → Note Digest → 本机缓存」中关闭持久缓存。
- **本文收藏**。侧栏列表读取仓库中的 `.obsidian/plugins/note-digest/data.json`。将同一仓库和该文件一起同步到另一台电脑，再在那里启用 Note Digest，即可看到同一篇笔记的收藏。使用 Obsidian Sync 时，在仓库配置同步中开启「已安装的社区插件列表」。使用 iCloud Drive 时，确保同步范围包含 `.obsidian` 文件夹。同步完成后可重启 Obsidian，让插件读取最新数据。 [Obsidian 同步设置](https://obsidian.md/help/sync/settings)
- **已写入笔记的内容**。文末学习卡片、独立学习笔记和 Claudian 批注是 Markdown，随相应的笔记文件同步。

## 当前支持范围

插件面向桌面端的英文 Markdown 阅读，界面和讲解使用简体中文，英文例句附中文译文。

阅读视图可高亮能核对位置的普通段落和 Markdown 表格单元格。遇到重复片段或复杂格式时，插件会核对实际收藏位置。无法确认位置的收藏可在侧栏或学习笔记中查看。译文可插入能与源码对应的普通正文段落，包括带常规 Markdown 格式的段落。手工改过原文后，请重新划选。

## 隐私与 AI 服务

- 主动翻译、解释或摘要时，请求直接发给 `api.deepseek.com`。选区查询发送选中的文本和有限的原文语境。全文摘要和全文翻译按批发送当前文章正文，跳过笔记属性、文首摘要、有插件标记的段下译文和文末学习区。
- 启用模型拟标题时，Codex 或 DeepSeek 备选使用当前这轮可见的提问和回答。选择「仅答案存为批注」时，拟标题仍可参考这轮提问，批注正文只写入答案。模型请求可能消耗对应服务的额度。
- DeepSeek 的密钥值保存在 Obsidian SecretStorage，插件的 `data.json` 记录密钥名称、设置、收藏和来源信息。点击插入或保存后才会将内容写入 Markdown。

## Digest 系列

从视频、信息流到自己的笔记仓库，我希望把每天正在看的内容，变成可以理解、积累和反复学习的材料。

| 项目 | 适合的场景 |
| --- | --- |
| [YouTube Digest · 我的 Fork](https://github.com/jasminemo1110/youtube-digest) | 看 YouTube 视频时，结合字幕、双语概览和语境解释整理学习记录。 |
| [X Digest](https://github.com/jasminemo1110/x-digest) | 阅读 X 推文和 Article，进行双语阅读、长文摘要、选词解释与摘录收藏。 |
| [Note Digest](https://github.com/jasminemo1110/note-digest) | 在 Obsidian 中阅读英文 Markdown，把单词、表达和金句直接存进自己的仓库。 |

三个项目分别安装、独立运行，目前没有自动同步学习记录或共用密钥的功能。

## 致谢

感谢 [Zara Zhang 的 YouTube Digest](https://github.com/zarazhangrui/youtube-digest)，最初提供了 Digest 的想法与开源起点。我的 YouTube Digest 基于该仓库 Fork；X Digest 将这一思路延伸到 X，Note Digest 则继续探索在 Obsidian 中阅读与学习的体验。

Note Digest 当前实现独立编写，未复制上述项目源码或提示词。来源与许可说明见[第三方声明](THIRD_PARTY_NOTICES.md)。

## 作者

**茉白 Jasmine** — 日语教师与教材作者出身，从零开始学习 vibe coding，正在把语言教学经验变成真正可用的 AI 学习工具。

- GitHub：[@jasminemo1110](https://github.com/jasminemo1110)
- X：[@jasminemobai](https://x.com/jasminemobai)
- 其他平台：搜索 **茉白Jasmine**

## 开发与后续计划

本地开发可按「从源码构建」安装依赖、运行测试和构建，再到 Obsidian 里复查改动。要通过 fork 调整 DeepSeek API 或接入其他服务，可从请求实现入手。 [从源码构建](#从源码构建) · [API 请求实现](src/provider.ts)

- [产品方案](docs/PRODUCT.md)
- [开发路线图](docs/ROADMAP.md)
- [验证流程](docs/TESTING.md)
- [架构决定](docs/ARCHITECTURE.md)

欢迎在 [Issues](https://github.com/jasminemo1110/note-digest/issues) 反馈使用问题和想法，或提交范围清晰的 Pull Request。反馈时请去掉私人文章内容和密钥。

## 许可证

[MIT](LICENSE) © 2026 茉白 Jasmine
