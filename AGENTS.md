# Note Digest 项目约定

## 定位与边界
- 独立 Obsidian 桌面插件，处理用户主动选择的 Markdown、PDF 文字层或侧栏文本，以及主动要求总结或翻译的 Markdown 文章；不依赖 X Digest 或 YouTube Digest 运行时。
- V1 英文 → 简体中文；语言策略保留日语扩展点，V2 再实现日语规则，不提前暴露未完成选项。
- 阅读和 AI 结果默认缓存在当前仓库的 Obsidian 本地应用存储，缓存不参与跨设备同步。主动关闭会清除持久缓存，本次运行仍可在内存中复用。只有明确点击插入、收藏或生成笔记才允许写入笔记。
- 英语学习与文章阅读分开。切换入口、查看已保存资料不发起 AI 请求。选区只发送选区及有限语境。仅主动点击全文操作才可发送当前 Markdown 正文，不扫描全库，不因选区长而自动预读全文。
- 全文预读、分节和翻译共用正文识别规则，排除属性、可识别的摘要、译文、个人批注和文末学习区。不能按字符集删除原作中的中文、数字、公式或引文。新的模型输入和资料需更新缓存标识，按请求范围和正文语境复用，禁止把不同文章的相同短句视为同一语境。
- API Key 通过 Obsidian SecretStorage 获取，data.json 仅存密钥名称；禁止日志、源码、测试夹具和导出包含真实密钥。
- AI 输出不可信：结构与长度校验，界面用 textContent，写 Markdown 时转义。

## 架构
- src/main.ts：Obsidian 生命周期、命令和选区捕获。
- src/view.ts：右侧学习栏与操作状态。
- src/core.ts：纯数据契约、原文定位、校验与安全插入。
- src/provider.ts：AI 请求与语言策略，不操作笔记。
- src/result-cache.ts：经过校验的 AI 结果复用，内存去重与可选的有界本机缓存。
- src/settings.ts：非敏感设置与 SecretStorage 选择界面。
- src/collection.ts：版本化收藏数据、同语境去重、串行事务、逐目标幂等追加；视图不得自行覆盖文件。
- src/word-vocabulary.ts：独立词汇笔记的 Bases 属性和卡片存在状态，保留正文及手工属性。
- src/vault-storage.ts：Vault.process、独占创建、未同步编辑保护。
- src/anchors.ts：排除生成学习区与段落锚点。
- src/markdown-source.ts：Markdown 结构、阅读选区映射和插入位置。
- src/pdf-selection.ts：从 Obsidian PDF 查看器读取同页选区，保留页码与规范化文字偏移。
- src/pdf-page.ts：识别查看器的当前页，并按同页文字的排列复原段落。
- src/pdf-highlights.ts：按已渲染的 PDF 文字层恢复收藏高亮，并显示短暂的跳转提示。
- src/article-material.ts：只从已核对的全文资料生成当前页的 Markdown。写入文首沿用完整摘要标记和位置核对，内容逐行引用，避免进入下一次文章请求。
- src/markdown-export.ts：资料和纯译文共用同目录新建逻辑。每次尝试前核对来源，遇重名递增序号，不覆盖已有笔记。
- src/article-summary.ts：全文摘要的本地分节与原文偏移。
- src/article-profile.ts：主动通读和分组综合、资料校验及本机读取。区分仅查缓存与允许发起请求的入口，校验术语、人物所在节和摘要编号。
- src/article-scope.ts 和 src/article-scope-dialog.ts：全文正文范围、批注核对、用户选择的本地复用与摘要重新定位。
- src/saved-paragraphs.ts：核对旧版译文组的来源、位置和完整性，在本地恢复可复用的译文。
- src/article-translation.ts：长选区和全文翻译的本地分篇、请求分批、进度、缓存与重试。
- src/section-translation.ts：构建分节、选区、分篇和全文译文的写入与撤销，核对生成区块、原文和 Markdown 结构。
- src/translation-library.ts：在本次运行中按来源快照暂存已完成的全文分篇。仅在本插件写入或撤销成功并校验改动后重算段落位置。合并只读本地结果，不发起翻译请求。
- src/translation-reader.ts：独立阅读标签页、逐段对齐和切换版式，不把正文写入工作区状态。
- src/translation-export.ts：按原文重新核对已完成的段落，提供纯文本和转义后的 Markdown。仅用户点击导出后允许独占新建译文笔记。
- src/translation-folds.ts：在当前 Markdown 视图开合译文，兼容旧框和滚动渲染，不改笔记。
- src/reading-layout.ts：长选区判断、本地段落范围、结果展示规则。
- src/reading-actions.ts：展示用精简语境和阅读快捷键保护；不改变 AI 分析上下文。
- src/highlights.ts：原文范围核对和 DOM 高亮；不修改源 Markdown。
- 设置与收藏共用 CollectionStore 持久化队列，禁止 saveData 只写设置而覆盖收藏。

## 数据保护
- 区分供 AI 使用的原文和写入所依赖的笔记快照。重用文章资料不代表可以沿用旧位置。只有重新核对原文范围、顺序与当前文件后才能写入。旧摘要删除或已标记的学习内容变化时，在最新快照上重建位置。无法确认的改动必须拒绝套用旧结果。
- 阅读页回到原文时，打开对应文件与定位原段落要分别判断。只有完整文首摘要区块发生变化且属性、后续内容一致时，才可修正阅读位置并复用原译文导出。正文有变化时可返回文件，不使用旧位置或过期译文。笔记写入仍需校验最新快照。
- 旧版译文仅在位置、分组和内容校验全部通过时用于补齐翻译，不能覆盖手改结果。回归测试使用合成内容和模拟接口，真实笔记仅可按用户指定范围本地只读核验，不得复制到仓库、日志或外发。
- 请求绑定来源文件、内容快照和选区；手工或未知原文变更后不得应用旧结果。插件自身译文插入可凭原子写入回执刷新当前选区快照，保持英文和 AI 分析语境不变；跨选区内部插入导致英文不再连续时不重定位。
- 批量译文只在用户主动加入时以一次 Vault.process 写入，跳过已有译文的位置。撤销按同一次写入标识、原文、段落位置和内容校验，保留旧版及其他批次。
- PDF 选区以文件版本和页码核验来源，收藏只写入 Markdown 学习笔记。
- 插入必须唯一、可确认地定位；重复文本无法确定位置时拒绝写入。
- 收藏保留当时的原句和语境；不随原文改动而静默更新。
- 不自动合并不同语境或覆盖用户修改过的学习记录。
- 用户主动点击“取消高亮并删除笔记”或“撤销”后才能删除对应卡片。撤销限于本次新增且未经改动的副本。新卡片使用起止标记，旧卡片只删除可精确匹配的生成文本。不得全文匹配单词删除，不删除原文、相邻记录或整个笔记文件。
- 删除先持久化取消状态和待重试意图，再逐目标删除；已取消但留有笔记或删除未完成的条目必须保留操作入口。
- 拆分旧独立词卡时先复制并核对新笔记，再移除旧笔记中的对应词卡。保留旧文件、原文末尾副本和卡片范围外的手工内容。
- 双目标保存需逐目标去重、报告部分失败，重试不得重复追加。

## 开发与验证
- npm test：行为测试；npm run build：类型检查与插件构建。
- 插件改动通过 `npm test` 和 `npm run build` 后，直接更新现有 English Learning Vault 中的 Note Digest，无需逐次确认或另建测试仓库。
- 安装目录为 `/Users/lixiaonan/Documents/English Learning Vault/.obsidian/plugins/note-digest/`。只替换构建产物 `main.js`、`manifest.json` 和 `styles.css`，保留 `data.json`、原有收藏、设置和笔记。安装后用 Obsidian CLI 重载插件并确认版本和启用状态，实际使用测试由茉白在该 Vault 中完成。
- 使用 main 维护已验证增量；不确定或大范围实验使用 codex/ 分支。
- 每个完整逻辑变更验证后及时提交，中文 message 写原因，精确 git add；不自行 push 或发布。
- 功能范围、进度和待办只在 docs/PRODUCT.md 与 docs/ROADMAP.md 维护。
