import * as vscode from 'vscode';
import { dirname, resolve } from 'path';
import { unsavedSection } from './embed-file-cache';
import { HAS_EMBED, preprocessEmbedsTracked } from './embed-preprocess';
import { isMarkdownLanguageId } from './markdown-language';
import type { ProjectFiles } from './project-files';
import { SectionFiles } from './section-files';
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

/** The sections of the paper shown */
interface Sections {
  document: vscode.TextDocument;
  files: SectionFiles;
  /** Where each path the paper reads leads, both of which are watched */
  targets: Map<string, string>;
  /** While they're read: for which version of the document, and the files
   *  that changed meanwhile, to read again after that. Told of at once, they'd
   *  keep a read on a slow drive from ending for as long as changes go on. */
  reading?: { version: number; changed: Set<string> };
}

/** The paths in `targets` that name `file` or what it leads to */
function pathsTo(file: string, targets: ReadonlyMap<string, string>): string[] {
  const target = targets.get(file) ?? file;
  return [...targets].filter(([path, to]) => path === file || to === target).map(([path]) => path);
}

/** What the count needs of the extension */
export interface WordCountHost {
  project?: ProjectFiles;
  /** The text of a file with unsaved edits */
  openMarkdown(file: string): string | undefined;
  /** Has the preview and export read a section again, as they keep what they
   *  read. Only the count watches one outside the workspace, or knows every
   *  link to a file that changed. */
  forget(file: string): void;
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
 * A paper with sections is counted once they're read, which mustn't hold up
 * the other extensions. The last count shows until then, or none for a paper
 * just opened. What's shown is always decided in updateWordCount, as the
 * editor or its selection can be another by the time they are.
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
  private sections: Sections | undefined;
  private static readonly DEBOUNCE_MS = 500;

  constructor(private readonly host: WordCountHost) {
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
   *  count without changing the parent document's version. The file is read
   *  again after an edit too, which can be saved by the time it's closed. */
  sectionChanged(file: string, onDisk = false): void {
    if (!this.sections) return;
    const { files, targets, reading } = this.sections;
    const paths = pathsTo(file, targets);
    if (onDisk) for (const path of paths) this.host.forget(path);
    if (reading) {
      // Also one that isn't known yet to be a section
      reading.changed.add(file);
      return;
    }
    if (!paths.length) return;
    for (const path of paths) files.changed(path);
    if (this.documentCount) this.documentCount.version = undefined;
    this.scheduleUpdate();
  }

  private forgetDocument(): void {
    this.documentCount = this.sections = undefined;
    this.watchSections();
  }

  /** The extension's workspace watcher doesn't see a paper opened as a
   *  single file, or a section outside the workspace. Watch just those
   *  folders, non-recursively, for as long as the count needs them. */
  private watchSections(targets = new Map<string, string>()): void {
    const known = this.sections?.targets;
    if (this.sections) this.sections.targets = targets;
    if (!targets.size && !this.sectionWatchers.size) return;
    const folders = new Set([...targets].flat().map(file => dirname(file)));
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
    // Nothing told of a change to one new here, but where the workspace's
    // watcher sees it by this path
    for (const [path, target] of targets) {
      if (known?.get(path) !== target && (path !== target || !vscode.workspace.getWorkspaceFolder(vscode.Uri.file(path)))) this.host.forget(path);
    }
  }

  /** The document's count, or its last one while its sections are read, if
   *  any. Selections still count just the text selected in the editor. */
  private countDocument(document: vscode.TextDocument): { text: string; tooltip: string | vscode.MarkdownString } | undefined {
    const kept = this.documentCount;
    if (kept && kept.document === document && kept.version === document.version && kept.acceptChanges === this.acceptChanges) {
      return kept;
    }
    const text = document.getText();
    if (isMarkdownLanguageId(document.languageId) && document.uri.scheme === 'file' && HAS_EMBED.test(text)) {
      void this.countPaper(document);
      return kept;
    }
    this.forgetDocument();
    return this.countText(document, text);
  }

  /** Count the assembled paper in either mode, once its sections are read, or
   *  not if it changes meanwhile. Where one of them did, it's counted again:
   *  another can have changed since it was looked at, with no watcher telling
   *  of it. */
  private async countPaper(document: vscode.TextDocument): Promise<void> {
    const { version } = document;
    const sections: Sections = this.sections ??= { document, files: new SectionFiles(), targets: new Map() };
    if (sections.reading?.version === version) return;
    const reading = sections.reading = { version, changed: new Set<string>() };
    const { project, openMarkdown } = this.host;
    const { fsPath } = document.uri;
    let isMixed: boolean;
    // Whether any was a section
    const readChanged = () => {
      const paths = [...reading.changed].flatMap(file => pathsTo(file, sections.targets));
      reading.changed.clear();
      for (const path of paths) sections.files.changed(path);
      return paths.length > 0;
    };
    try {
      const read = await sections.files.read(disk => {
        // Only paths the reader allows, including files missing for now.
        const targets = new Map<string, string>();
        const paper = preprocessEmbedsTracked(document.getText(), {
          project,
          resolveRelative: (base, path) => resolve(dirname(base), path),
          identity: disk.identity,
          readFile: (file, limit, resolved) => {
            const real = resolved && vscode.Uri.file(resolved).fsPath;
            // Keep watching a deleted target for recreation, but never read
            // its old path in place of the missing file.
            targets.set(file, real ?? sections.targets.get(file) ?? file);
            return unsavedSection(openMarkdown, file, limit, real) ?? disk.readFile(file, limit);
          },
        }, fsPath, 0, { wordCount: this.acceptChanges ? 'accepted' : 'written' });
        // Before a file is looked at, so a change after that is told of
        this.watchSections(new Map([...sections.targets, ...targets]));
        return { paper, targets };
      }, path => path === fsPath || !project || project.has(path, fsPath), () => this.sections !== sections || document.version !== version,
      // What changed while it waited for the last is looked at after that
      readChanged);
      if (!read) return;
      // Of all it went by, as one that was a link to the paper for a moment
      // isn't in what it gives
      isMixed = readChanged();
      this.watchSections(read.targets);
      // Keep each generated fence or HTML closer for parsing the next file,
      // but don't count it.
      this.countText(document, read.paper.output, read.paper.addedBlockEnds);
    } finally {
      readChanged();
      if (sections.reading === reading) sections.reading = undefined;
    }
    this.updateWordCount();
    // One section as it was before can be counted with another as it is after,
    // so that's counted again. It shows until then, as changes may go on.
    if (isMixed) {
      if (this.documentCount) this.documentCount.version = undefined;
      this.scheduleUpdate();
    }
  }

  private countText(document: vscode.TextDocument, text: string, addedBlockEnds?: number[]): { text: string; tooltip: string | vscode.MarkdownString } {
    const { acceptChanges } = this;
    const counted = countedText(text, acceptChanges, addedBlockEnds);
    const words = counted.words();
    const bySection = isMarkdownLanguageId(document.languageId) ? countSections(counted, acceptChanges).sections : [];
    const tooltip = wordCountTooltip(acceptChanges, bySection.length ? wordCountLines({ total: words, sections: bySection }) : undefined);
    this.documentCount = { document, version: document.version, acceptChanges, text: wordCountText(words, acceptChanges), tooltip };
    return this.documentCount;
  }

  /**
   * Updates the word count display based on the current editor state.
   *
   * This method:
   * - Gets the active text editor
   * - Checks if the document is a text document (markdown or plaintext)
   * - Hides the status bar if not applicable, or not counted yet
   * - Calculates word count based on selection state
   * - Updates and shows the status bar item
   */
  private updateWordCount(): void {
    // Get active text editor
    const editor = vscode.window.activeTextEditor;
    if ((this.sections ?? this.documentCount)?.document !== editor?.document) this.forgetDocument();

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
    const counted = selections.every(selection => selection.isEmpty)
      ? this.countDocument(editor.document)
      : {
          text: wordCountText(selections.reduce((words, selection) => words + this.count(editor.document.getText(selection)), 0), this.acceptChanges),
          tooltip: wordCountTooltip(this.acceptChanges),
        };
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
