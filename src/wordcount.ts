import * as vscode from 'vscode';
import { dirname } from 'path';
import type { EmbedFileCache } from './embed-file-cache';
import { HAS_EMBED } from './embed-preprocess';
import { isMarkdownLanguageId } from './markdown-language';
import { countSections, wordCountLines } from './section-word-counts';
import { SectionsAhead } from './sections-ahead';
import { countAcceptedWords, countWords, countedText } from './word-tally';

export { countAcceptedWords, countWords };

/**
 * Checks if the given document is a text document (Markdown or plaintext).
 *
 * This function determines whether a document should display word count information
 * based on its language ID. Only supported Markdown and plaintext documents are considered
 * text documents for word counting purposes.
 *
 * @param document - An object with a languageId property
 * @returns true if the document's languageId is a supported Markdown ID or "plaintext", false otherwise
 *
 * @example
 * isTextDocument({ languageId: "markdown" }) // returns true
 * isTextDocument({ languageId: "python-markdown" }) // returns true
 * isTextDocument({ languageId: "plaintext" }) // returns true
 * isTextDocument({ languageId: "typescript" }) // returns false
 */
export function isTextDocument(document: { languageId: string }): boolean {
  return isMarkdownLanguageId(document.languageId) || document.languageId === "plaintext";
}

/** The status bar item's command, which turns counting with changes accepted on or off */
export const TOGGLE_ACCEPTED_WORD_COUNT_COMMAND = 'manuscript-markdown.toggleWordCountAcceptChanges';
const ACCEPT_CHANGES_SETTING = 'wordCount.acceptChanges';

/**
 * The status bar item's text for `words`, counted with changes accepted
 * or not.
 */
export function wordCountText(words: number, acceptChanges: boolean): string {
  return '$(book) ' + words + (acceptChanges ? ' words (accepted)' : ' words');
}

/** What a hover over the status bar item shows: what it counts, then, for a
 *  document with `sections`, the words in each, as lines of the CLI's
 *  --word-count */
function wordCountTooltip(acceptChanges: boolean, sections?: string[]): string | vscode.MarkdownString {
  const about = acceptChanges
    ? 'Words with every change accepted and comments left out. Click to count the text as written.'
    : 'Words as written. Click to count them with every change accepted.';
  // A code block shows a heading's text as it is, and keeps the indents
  return sections ? new vscode.MarkdownString(about).appendCodeblock(sections.join('\n'), 'text') : about;
}

/**
 * Controller class that manages the word count status bar item.
 *
 * This class is responsible for:
 * - Creating and configuring the status bar item
 * - Registering event listeners for editor, selection, and document changes
 * - Updating the status bar display based on current editor state
 * - Cleaning up resources on disposal
 *
 * The whole document's count is kept for its version until one of its
 * included sections changes. Moving the cursor rereads none of them.
 *
 * Nothing here waits for a disk. A document without sections is counted at
 * once. One with them is counted from those in memory, and again once those
 * that weren't, or had changed, are read. Reading ends in updateWordCount and
 * shows nothing of its own, as the editor, its text or its selection can be
 * another by then.
 */
export class WordCountController {
  private statusBarItem: vscode.StatusBarItem;
  private disposables: vscode.Disposable[];
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private acceptChanges: boolean;
  private readonly sectionWatchers = new Map<string, vscode.FileSystemWatcher>();
  private documentCount: {
    document: vscode.TextDocument;
    version: number | undefined;
    acceptChanges: boolean;
    text: string;
    tooltip: string | vscode.MarkdownString;
  } | undefined;
  /** The document `documentCount` and `sections` are of */
  private shown: vscode.TextDocument | undefined;
  /** Its sections, if it includes any */
  private sections: SectionsAhead | undefined;
  private static readonly DEBOUNCE_MS = 500;

  constructor(private readonly embedFiles: EmbedFileCache) {
        // Create status bar item with left alignment and priority 100
        this.statusBarItem = vscode.window.createStatusBarItem(
          vscode.StatusBarAlignment.Left,
          100
        );
        this.statusBarItem.command = TOGGLE_ACCEPTED_WORD_COUNT_COMMAND;
        this.acceptChanges = WordCountController.readAcceptChanges();

        // Initialize disposables array
        this.disposables = [];

        this.disposables.push(
          vscode.commands.registerCommand(TOGGLE_ACCEPTED_WORD_COUNT_COMMAND, () => this.toggleAcceptChanges())
        );

        this.disposables.push(
          vscode.workspace.onDidChangeConfiguration(e => {
            if (!e.affectsConfiguration('manuscriptMarkdown.' + ACCEPT_CHANGES_SETTING)) return;
            this.acceptChanges = WordCountController.readAcceptChanges();
            this.updateWordCount();
          })
        );

        // Which sections a paper may read is by the open folders (see
        // project-files.ts)
        this.disposables.push(
          vscode.workspace.onDidChangeWorkspaceFolders(() => {
            if (this.documentCount) this.documentCount.version = undefined;
            this.scheduleUpdate();
          })
        );

        // Register onDidChangeActiveTextEditor listener
        this.disposables.push(
          vscode.window.onDidChangeActiveTextEditor(() => {
            this.updateWordCount();
          })
        );

        // Register onDidChangeTextEditorSelection listener (debounced)
        this.disposables.push(
          vscode.window.onDidChangeTextEditorSelection(() => {
            this.scheduleUpdate();
          })
        );

        // Register onDidChangeTextDocument listener (debounced), for the
        // shown document alone, as output channels change often
        this.disposables.push(
          vscode.workspace.onDidChangeTextDocument(e => {
            if (e.document === vscode.window.activeTextEditor?.document) this.scheduleUpdate();
          })
        );

        // Perform initial update to set correct state
        this.updateWordCount();
      }

  private static readAcceptChanges(): boolean {
    return vscode.workspace.getConfiguration('manuscriptMarkdown').get<boolean>(ACCEPT_CHANGES_SETTING, false);
  }

  /** Turn counting with changes accepted on or off, in the workspace's
   *  settings where they set it, as the preview's markup toggle does */
  private async toggleAcceptChanges(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('manuscriptMarkdown');
    const target = cfg.inspect(ACCEPT_CHANGES_SETTING)?.workspaceValue !== undefined
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
    await cfg.update(ACCEPT_CHANGES_SETTING, !this.acceptChanges, target);
  }

  /**
   * Schedules a debounced word count update.
   * Cancels any existing pending timer and sets a new one.
   */
  private scheduleUpdate(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      this.updateWordCount();
    }, WordCountController.DEBOUNCE_MS);
  }


  /**
   * Disposes all resources used by the controller.
   */
  dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    this.forgetDocument();
    this.statusBarItem.dispose();
    this.disposables.forEach(d => { d.dispose(); });
  }
  /**
   * Checks if the given document is a text document (markdown or plaintext).
   *
   * @param document - The document to check
   * @returns true if the document is markdown or plaintext, false otherwise
   */
  private isTextDocument(document: vscode.TextDocument): boolean {
    return isTextDocument(document);
  }

  private count(text: string): number {
    return this.acceptChanges ? countAcceptedWords(text) : countWords(text);
  }

  /** An edit, a discarded draft or a file change can change the paper's
   *  count without changing the parent document's version. */
  sectionChanged(file: string, onDisk = false): void {
    if (!this.sections?.changed(file, onDisk)) return;
    // One on disk is counted once it's read again, if it isn't as it was
    if (!onDisk && this.documentCount) this.documentCount.version = undefined;
    this.scheduleUpdate();
  }

  /** Read the sections that aren't in memory or may have changed, and count
   *  the paper again if any wasn't as it was */
  private async readSections(): Promise<void> {
    const { sections } = this;
    const version = vscode.window.activeTextEditor?.document.version;
    if (!sections || version === undefined || !await sections.read(version)) return;
    if (this.documentCount) this.documentCount.version = undefined;
    this.updateWordCount();
  }

  private forgetDocument(): void {
    this.documentCount = undefined;
    this.sections?.close();
    this.sections = undefined;
    this.watchSections();
  }

  /** The extension's workspace watcher doesn't see a paper opened as a
   *  single file, or a section outside the workspace. Watch just those
   *  folders, non-recursively, for as long as the count needs them. */
  private watchSections(): void {
    if (!this.sections && !this.sectionWatchers.size) return;
    const folders = new Set<string>();
    for (const path of this.sections?.paths() ?? []) folders.add(dirname(path));
    for (const [folder, watcher] of this.sectionWatchers) {
      if (folders.has(folder)) continue;
      watcher.dispose();
      this.sectionWatchers.delete(folder);
    }
    for (const folder of folders) {
      if (this.sectionWatchers.has(folder) || vscode.workspace.getWorkspaceFolder(vscode.Uri.file(folder))) continue;
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '*.[mM][dD]'));
      const changed = (uri: vscode.Uri) => this.sectionChanged(uri.fsPath, true);
      watcher.onDidCreate(changed);
      watcher.onDidChange(changed);
      watcher.onDidDelete(changed);
      this.sectionWatchers.set(folder, watcher);
    }
  }

  /** Count the assembled paper in either mode, or give the last count while
   *  a section is yet to be read, if there's one. Selections still count just
   *  the text selected in the editor. */
  private countDocument(document: vscode.TextDocument): { text: string; tooltip: string | vscode.MarkdownString } | undefined {
    const kept = this.documentCount;
    if (kept && kept.document === document && kept.version === document.version && kept.acceptChanges === this.acceptChanges) {
      return kept;
    }
    let text = document.getText();
    let addedBlockEnds: number[] | undefined;
    if (isMarkdownLanguageId(document.languageId) && document.uri.scheme === 'file' && HAS_EMBED.test(text)) {
      this.sections ??= new SectionsAhead(document.uri.fsPath, this.embedFiles, {
        fsPath: path => vscode.Uri.file(path).fsPath,
        isWatched: path => !!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(path)),
      });
      const paper = this.sections.assemble(text, this.acceptChanges ? 'accepted' : 'written');
      // Before they're read, so a change after that is told of
      this.watchSections();
      if (!paper) return kept;
      text = paper.output;
      // Keep each generated fence or HTML closer for parsing the next file,
      // but don't count it.
      addedBlockEnds = paper.addedBlockEnds;
    } else if (this.sections) {
      this.forgetDocument();
    }
    const counted = countedText(text, this.acceptChanges, addedBlockEnds);
    const words = counted.words();
    const bySection = isMarkdownLanguageId(document.languageId) ? countSections(counted, this.acceptChanges).sections : [];
    const tooltip = wordCountTooltip(this.acceptChanges, bySection.length ? wordCountLines({ total: words, sections: bySection }) : undefined);
    this.documentCount = { document, version: document.version, acceptChanges: this.acceptChanges, text: wordCountText(words, this.acceptChanges), tooltip };
    return this.documentCount;
  }

  /**
   * Updates the word count display based on the current editor state.
   *
   * This method:
   * - Gets the active text editor
   * - Checks if the document is a text document (markdown or plaintext)
   * - Hides the status bar if not applicable, or while a paper's sections are
   *   first read
   * - Calculates word count based on selection state
   * - Updates and shows the status bar item
   */
  private updateWordCount(): void {
    // Get active text editor
    const editor = vscode.window.activeTextEditor;
    if (this.shown !== editor?.document) {
      this.forgetDocument();
      this.shown = editor?.document;
    }

    // Check if editor exists and document is text document
    if (!editor || !this.isTextDocument(editor.document)) {
      // Hide status bar if not applicable
      this.statusBarItem.hide();
      return;
    }

    // Get selections from editor
    const selections = editor.selections;

    // Use the entire document when no text is selected, else each selection
    // on its own, as a table is one only from the start of a line
    const isWhole = selections.every(selection => selection.isEmpty);
    const counted = isWhole
      ? this.countDocument(editor.document)
      : {
          text: wordCountText(selections.reduce((words, selection) => words + this.count(editor.document.getText(selection)), 0), this.acceptChanges),
          tooltip: wordCountTooltip(this.acceptChanges),
        };
    if (isWhole) void this.readSections();

    if (!counted) {
      this.statusBarItem.hide();
      return;
    }

    this.statusBarItem.text = counted.text;
    this.statusBarItem.tooltip = counted.tooltip;

    // Show status bar item
    this.statusBarItem.show();
  }
}
