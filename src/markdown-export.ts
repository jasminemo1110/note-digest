/** The suffix is a fixed plugin label, never text from a provider. */
export function siblingMarkdownPath(path: string, suffix: string): string {
  if (!/\.md$/i.test(path) || /[\\:\0\r\n]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('无法确认原笔记的目录。');
  }
  return path.slice(0, -3) + ' - ' + suffix + '.md';
}

export interface ExportVault {
  getAbstractFileByPath(path: string): unknown;
  create(path: string, data: string): Promise<unknown>;
}

/** Use Vault.create exclusively. A second writer may claim a name during the asynchronous source check. */
export async function createMarkdownNote(vault: ExportVault, path: string, markdown: string,
  verify: () => void | Promise<void>): Promise<string> {
  for (let number = 1; ; number++) {
    const target = number === 1 ? path : `${path.slice(0, -3)} (${number}).md`;
    if (vault.getAbstractFileByPath(target)) continue;
    await verify();
    try {
      await vault.create(target, markdown);
      return target;
    } catch (error) {
      // Only a confirmed collision permits another create. An unrelated I/O error can be ambiguous.
      if (!vault.getAbstractFileByPath(target) || !(error instanceof Error) ||
          !(/already exists?|EEXIST|已存在/i.test(error.message) || ('code' in error && error.code === 'EEXIST'))) throw error;
    }
  }
}
