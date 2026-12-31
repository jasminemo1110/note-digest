# Note Digest

[简体中文](README.md) · **English** · [Latest release](https://github.com/jasminemo1110/note-digest/releases/latest) · [Installation](#installation)

Read English Markdown and PDFs in Obsidian, look up expressions in context, and save the sentences that helped you understand them. Note Digest runs on **Obsidian desktop 1.11.5 or later**. The interface, translations, and explanations are in **Simplified Chinese**. This guide includes the Chinese button labels.

| I want to… | Start here |
| --- | --- |
| [Understand a word in this sentence](#english-vocabulary-and-expressions) | In Reading view, select it and press `D`, then choose **语境解释** |
| [Get the gist of a Markdown article](#article-reading-and-translation) | **文章阅读 → Digest 全文** |
| [Read English first and reveal Chinese when needed](#dedicated-reader) | **文章阅读 → 阅读本文** |
| [Translate a page of a PDF](#reading-english-pdfs) | Open it in Obsidian and choose **翻译本页** |
| Ask a follow-up question | Select part of a result and choose **问 Claudian** with [Claudian](#claudian-integration-optional) enabled |

## English vocabulary and expressions

Suppose you read “The report glosses over the main trade-off.” Select *glosses over* and click **Digest**. **翻译** gives you the meaning in this sentence. **语境解释** helps you learn *gloss over* as an expression, with usage notes and bilingual examples. When a phrase can be traced to the sentence, use **本句表达 → 收藏此表达** to save it with its original context.

- **Look up a word.** Check the pronunciation, meaning, and dictionary form. Explanations may include other common senses, related words, or a suggested correction. In Markdown, you can insert pronunciation and meaning in parentheses and undo each separately.
- **Keep reading.** Select English in a result or sidebar and press `D` to look it up. Use the back and forward arrows to revisit results at the same scroll position. In Markdown Reading view, press `N` on a selection to translate and save a sentence. In the editor, use the command palette or assign a hotkey.
- **Summarize a passage.** Choose **英语学习 → Digest 选中段落** for up to 12,000 selected characters. For a long selection, choose your action before processing. This stays within the selection and skips full-article analysis.

### Save and revisit what you learned

Choose **收藏到学习笔记** to save a card at the end of the source, in a separate note, or both. If the source position is uncertain, you can still save a separate note. Open **本文收藏** to jump back to a passage, remove a highlight, or delete the corresponding saved cards. Only verified positions are highlighted.

| Saved material | Folder | Organization |
| --- | --- | --- |
| Words | `Digest/单词学习/` | One note per headword, with examples from different articles |
| Expressions | `Digest/表达学习/` | Phrases and patterns with their source sentences |
| Memorable sentences | `Digest/文章学习/` | Grouped by article |

To review words and expressions together, enable Obsidian’s **Bases** core plugin and put the [vocabulary template](examples/Note%20Digest%20单词表.base) in `Digest/`. The table includes parts of speech, pronunciations, common meanings, and links to related words you have saved.

## Article reading and translation

Open a Markdown note and choose **文章阅读**. You can translate immediately, read a summary first, or open the reader without an AI request. Switching back to **英语学习** displays your saved items for this article.

### Get an overview or translate one section

**Digest 全文** analyzes the article and opens the summary. Choose **定位原文** to find a section or **翻译本节** to translate just that section. For articles over 40 sections, review the proposed parts and choose one, or select **通读全部并生成文章资料** for a combined analysis. If the summary fails, the sidebar waits for you to choose **重试摘要**. Retrying may incur another charge.

| Tab | Contents |
| --- | --- |
| 摘要 | Overview and section summaries |
| 术语表 | Terms, proposed translations, meanings, and links to source sections |
| 其他资料 | Argument structure, relationships between people and organizations, and style guidance |

Use **文章资料** to reopen the cached glossary and switch tabs locally. Each populated tab can be exported to a separate Markdown file or added as a collapsed callout near the top of the article with **加入原文**. **仅添加概览** inserts just the overview.

### Translate or resume an article

**翻译全文** works independently of the summary. Each part is limited to **5,000 English words or 40 batches**, whichever comes first. For longer articles, pick a part from the list. You can stop, resume, or retry failed batches. Each request includes the paragraphs being translated in that batch. Check names and terminology across batches yourself, as the model receives neither the glossary nor neighboring batches.

- **Resume a partially translated article.** Note Digest reuses verified translations and cached results, then requests missing passages. It preserves manual edits in the source. If it cannot verify an edited translation, the sidebar may offer a new translation for that paragraph.
- **Check mixed-language notes.** When **核对文章正文** appears, select only text that belongs to the original article. Mark personal comments with `%% … %%` or a `> [!note-digest-note]` callout. To review a previous choice, run **核对文章正文与中文批注**.
- **Keep translations in the source.** Choose **将全文译文加入原文** or the equivalent for a part or section. Each translated paragraph appears in a collapsed callout under the English. Use **展开本文译文** or **收起本文译文** for the whole note. Undo removes only verified content from that insertion.

## Dedicated reader

Choose **文章阅读 → 阅读本文** to open the whole article in a separate tab. **阅读本篇** opens just one translated part. The reader can display translations before you insert anything into the source.

1. **Pick a layout.** Switch between English only (**仅看原文**), side by side (**左右对照**), alternating paragraphs (**上下对照**), and Chinese only (**仅看译文**). Missing translations are marked. Use the toolbar to summarize, translate, or open cached materials. Actions labeled 全文 apply to the entire article, even when reading one part.
2. **Study in place.** Select English and press `D` to look it up. Choose **收藏到学习笔记** to save a card. **在原文加括号** writes a pronunciation or meaning into the source Markdown and shows it in the reader. Use **回到原文** to return to the article. While the reader tab stays open, **回到阅读页** in the source title bar returns to that tab with its layout and position.
3. **Write your own notes.** Click **新建阅读笔记** to create a separate Markdown note beside the article. Obsidian opens it in an editable right pane and saves your changes. All parts share this note. Both files get native links, so you can navigate between them without the plugin. Run **补上阅读笔记双链** to link an older pair.
4. **Take the translation with you.** Once the selected part or article is complete, copy the Chinese text or export a translation-only note such as `Essay - 译文.md`. A name collision adds a number. When all parts are ready in the same session, export the whole translation in source order. After a restart, **阅读本文** can recover verified translations from the source and local cache.

## Reading English PDFs

Open a PDF with selectable text in Obsidian’s built-in viewer. Select English on one page and press `D` or click **Digest**. Lookups use nearby text on that page. Cards go into separate Markdown notes. The PDF stays unchanged.

- Jump from a saved card to its source. Verified highlights reappear when you change pages, zoom, or reopen the file. If an exact match is unavailable, use the page link.
- Choose **翻译本页** for English and Chinese paragraph pairs in the sidebar. The page number stays visible as you turn pages. Retry individual failures or reuse cached results for the same page and file version.
- For complex layouts, select the passage manually if the reading order is unclear. Scanned images, cross-page selections, and automatic whole-book translation are unsupported.

## Claudian integration (optional)

[Claudian](https://github.com/YishenTu/claudian) lets you continue a conversation about a passage and keep the answer alongside it. Note Digest works independently.

**Ask a question.** Select part of a translation, explanation, or summary and click **问 Claudian**. The selection and corresponding source text or article title go into the current conversation’s draft. Add your question and send it yourself.

**Save a reply.** Select a sentence or place the cursor in a Markdown paragraph. Under a completed reply in Claudian’s main chat, choose **将问答存为批注** for the exchange or **仅答案存为批注** for the answer. The folded callout can also sit beside an example in a word or expression note.

**Choose a title source.** Under **批注标题**, the Claudian session model is enabled by default. Currently this uses Codex with Claudian’s configured CLI, proxy, and selected model. A separate request generates the title without adding a chat turn. The optional DeepSeek fallback is off by default. Local rules supply a title if neither model is available. Even an answer-only title may use the visible question and answer.

## Installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the same [GitHub release](https://github.com/jasminemo1110/note-digest/releases/latest). The optional `note-digest-vocabulary.base` template belongs in `Digest/` in your vault.
2. Put all three files in `.obsidian/plugins/note-digest/` inside your vault. Enable **Note Digest** under **Settings → Community plugins**. To upgrade, disable the plugin, replace only those three files, keep `data.json` and your notes, then re-enable it.
3. For AI features, create a [DeepSeek API key](https://platform.deepseek.com/api_keys). Save it in **Settings → Keychain** under a name such as `deepseek`. In **Settings → Note Digest → AI 服务 → DeepSeek API Key**, select that entry.
4. Select an English word and click **Digest**. If the request fails, check the selected key and your DeepSeek balance.

<details>
<summary>Install with a local AI assistant</summary>

```text
Install https://github.com/jasminemo1110/note-digest in Obsidian.
Confirm the target vault path with me. Use the latest stable GitHub
release and download main.js, manifest.json and styles.css from that
same tag. Verify the manifest version. Copy only these files to
.obsidian/plugins/note-digest/ in the vault. Keep data.json, all notes
and other settings intact. Tell me how to enable the plugin.
Do not read, request or change my API key.
```

</details>

## Privacy, storage, and sync

- **AI requests.** Translation, explanations, and summaries use `api.deepseek.com` and may incur charges. Lookups send selected text and limited context. PDF page translation sends text from the current page only. Full analysis sends the confirmed article body in one or more groups and may submit group summaries for synthesis. Article processing skips properties, recognized generated content, excluded comments, and the study area. Your separate reading note stays outside the article analysis.
- **Local results.** Opening the reader, changing layouts, and viewing cached materials make no AI requests. The per-vault cache stays on this device. Disable persistence under **本机缓存** to clear it and keep results in memory for the session.
- **Sync.** Sync Markdown files to carry cards, annotations, and reading-note links between devices. The records used to recognize inline parentheses stay local, so another device may ask you to confirm them again. To carry the sidebar collection too, sync the vault’s `.obsidian/plugins/note-digest/data.json`. It stores settings, saved items, source information, and the key name. Obsidian SecretStorage holds the key value.

## Development

With Node.js 20+, npm, and Git installed, run the following commands. Copy the three plugin files from the project root as described under [Installation](#installation).

```bash
git clone https://github.com/jasminemo1110/note-digest.git
cd note-digest
npm ci
npm test
npm run build
```

[Product](docs/PRODUCT.md) · [Roadmap](docs/ROADMAP.md) · [Architecture](docs/ARCHITECTURE.md) · [Testing](docs/TESTING.md) · [API implementation](src/provider.ts)

Feedback and focused pull requests are welcome. Remove private passages and credentials before posting an [issue](https://github.com/jasminemo1110/note-digest/issues).

## Digest series and credits

I build tools for learning from the things I already read and watch. My [YouTube Digest fork](https://github.com/jasminemo1110/youtube-digest) works with video captions, [X Digest](https://github.com/jasminemo1110/x-digest) covers posts and articles on X, and [Note Digest](https://github.com/jasminemo1110/note-digest) brings that idea to Obsidian. Each runs independently, with its own credentials and learning records.

Thanks to Zara Zhang for [the original YouTube Digest](https://github.com/zarazhangrui/youtube-digest), which inspired this series. Note Digest was written independently. See [third-party notices](THIRD_PARTY_NOTICES.md).

**茉白 Jasmine** · Japanese teacher and textbook author building AI tools for language learners. [GitHub](https://github.com/jasminemo1110) · [X](https://x.com/jasminemobai)

[MIT License](LICENSE) © 2026 茉白 Jasmine
