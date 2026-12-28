import * as vscode from 'vscode';
import { dirname } from 'path';
import type { EmbedFileCache } from './embed-file-cache';
import { HAS_EMBED, preprocessEmbedsTracked } from './embed-preprocess';
import { isMarkdownLanguageId } from './markdown-language';
import { countSections, wordCountLines } from './section-word-counts';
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

// Watch both the path as written and the file it names. Several directives
// can reach the same target under different keys in the shared file cache.
type Sections = Map<string, { target: string; paths: Set<string> }>;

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
    words: number;
    tooltip: string | vscode.MarkdownString;
    sections?: Sections;
  } | undefined;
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
    this.documentCount = undefined;
    this.watchSections();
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
    const kept = this.documentCount;
    const section = kept?.sections?.get(file);
    if (!kept || !section) return;
    if (onDisk) for (const path of section.paths) this.embedFiles.invalidate(path);
    // Keep tracking the other sections while a burst of edits settles.
    kept.version = undefined;
    this.scheduleUpdate();
  }

  /** The extension's workspace watcher doesn't see a paper opened as a
   *  single file, or a section outside the workspace. Watch just those
   *  folders, non-recursively, for as long as the count needs them. */
  private watchSections(sections?: Sections): void {
    if (!sections && !this.sectionWatchers.size) return;
    const folders = new Set<string>();
    sections?.forEach((_, file) => folders.add(dirname(file)));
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

  /** Count the assembled paper in either mode. Selections still count
   *  just the text selected in the editor. */
  private countDocument(document: vscode.TextDocument): { words: number; tooltip: string | vscode.MarkdownString } {
    const kept = this.documentCount;
    if (kept && kept.document === document && kept.version === document.version && kept.acceptChanges === this.acceptChanges) {
      return kept;
    }
    let text = document.getText();
    let addedBlockEnds: number[] | undefined;
    let sections: Sections | undefined;
    if (isMarkdownLanguageId(document.languageId) && document.uri.scheme === 'file' && HAS_EMBED.test(text)) {
      const resolver = this.embedFiles.resolver;
      const paper = preprocessEmbedsTracked(text, {
        resolveRelative: (base, path) => resolver.resolveRelative(base, path),
        project: resolver.project,
        readFile: (file, limit, resolved) => {
          // Only paths the reader allows, including files missing for now.
          sections ??= new Map();
          const previous = kept?.sections?.get(file);
          const real = resolved && vscode.Uri.file(resolved).fsPath;
          // Keep watching a deleted target for recreation, but never read
          // its old path in place of the missing file.
          const target = real ?? previous?.target ?? file;
          const section = sections.get(target) ?? { target, paths: new Set<string>() };
          // Only reuse a newly tracked file's cached bytes when a workspace
          // watcher covered that exact path while the paper was inactive.
          // A missing target may have been deleted through another name.
          if (!section.paths.has(file) && !previous?.paths.has(file)
            && (real !== file || !vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file)))) {
            this.embedFiles.invalidate(file);
          }
          section.paths.add(file);
          sections.set(file, section);
          sections.set(target, section);
          return resolver.readFile(file, limit, real);
        },
      }, document.uri.fsPath, 0, { wordCount: this.acceptChanges ? 'accepted' : 'written' });
      text = paper.output;
      // Keep each generated fence or HTML closer for parsing the next file,
      // but don't count it.
      addedBlockEnds = paper.addedBlockEnds;
    }
    this.watchSections(sections);
    const counted = countedText(text, this.acceptChanges, addedBlockEnds);
    const words = counted.words();
    const bySection = isMarkdownLanguageId(document.languageId) ? countSections(counted, this.acceptChanges).sections : [];
    const tooltip = wordCountTooltip(this.acceptChanges, bySection.length ? wordCountLines({ total: words, sections: bySection }) : undefined);
    this.documentCount = { document, version: document.version, acceptChanges: this.acceptChanges, words, tooltip, sections };
    return this.documentCount;
  }

  /**
   * Updates the word count display based on the current editor state.
   *
   * This method:
   * - Gets the active text editor
   * - Checks if the document is a text document (markdown or plaintext)
   * - Hides the status bar if not applicable
   * - Calculates word count based on selection state
   * - Updates and shows the status bar item
   */
  private updateWordCount(): void {
    // Get active text editor
    const editor = vscode.window.activeTextEditor;
    if (this.documentCount && this.documentCount.document !== editor?.document) {
      this.documentCount = undefined;
      this.watchSections();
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
    const { words, tooltip } = selections.every(selection => selection.isEmpty)
      ? this.countDocument(editor.document)
      : {
          words: selections.reduce((words, selection) => words + this.count(editor.document.getText(selection)), 0),
          tooltip: wordCountTooltip(this.acceptChanges),
        };

    this.statusBarItem.text = wordCountText(words, this.acceptChanges);
    this.statusBarItem.tooltip = tooltip;

    // Show status bar item
    this.statusBarItem.show();
  }
}
