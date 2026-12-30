import { Modal, type App } from 'obsidian';
import type { ScopeReview } from './article-scope';

/** A local review. Dismissing the modal never submits or translates the note. */
export function reviewArticleScope(app: App):ScopeReview {
  return (items,prior)=>new Promise(resolve=>{
    class Review extends Modal {
      onOpen() {
        const root=this.contentEl;
        this.setTitle('核对文章正文');
        root.createEl('p',{text:'以下内容可能是批注或原作中的中文。只勾选属于原文的内容，未勾选的部分从全文分析和翻译中排除。原笔记保持不变。'});
        const list=root.createDiv();
        list.style.maxHeight='45vh';
        list.style.overflow='auto';
        const entries=items.map((item,i)=>{
          const label=list.createEl('label');
          label.style.display='block';
          label.style.padding='0.6em 0';
          const box=label.createEl('input',{type:'checkbox'});
          box.checked=prior[i];
          label.createSpan({text:item.inline ? ' 包含 '+item.text : ' 包含这段文字'});
          label.createDiv({text:item.context,cls:'note-digest-muted'});
          return box;
        });
        const buttons=root.createDiv({cls:'note-digest-actions'});
        buttons.createEl('button',{text:'全部勾选'}).onclick=()=>entries.forEach(b=>b.checked=true);
        buttons.createEl('button',{text:'全部排除'}).onclick=()=>entries.forEach(b=>b.checked=false);
        buttons.createEl('button',{text:'取消'}).onclick=()=>this.close();
        buttons.createEl('button',{text:'按此范围继续',cls:'mod-cta'}).onclick=()=>{
          resolve(entries.map(b=>b.checked)); this.close();
        };
      }
      onClose() { resolve(undefined); }
    }
    new Review(app).open();
  });
}
