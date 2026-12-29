# Work on a shared Word file with OneDrive or SharePoint on Windows

Your coauthors can keep opening the same Word link while you edit Markdown in a Git project. A **symbolic link** (symlink) puts the shared `paper.docx` beside `paper.md` in VS Code's Explorer. The Word file itself stays in the folder OneDrive syncs.

> **Not yet tested on Windows.** We have only tested this workflow on [Mac](onedrive-sharepoint-mac.md). Windows supports symlinks too, and the steps below use its own commands. Try them with a copy of your document first, and [tell us](https://github.com/jbearak/manuscript-markdown/issues) if something doesn't work.

The key choice is **Replace Target** when you export to Word. It writes through the link to the shared document. Before you do that, bring back any edits made in Word.

## Allow symlinks

Windows lets only administrators create symlinks unless Developer Mode is on. Open **Settings**, search for **Developer Mode** and [turn it on](https://learn.microsoft.com/en-us/windows/advanced-settings/developer-mode). You need administrator access to do this, and an organization can disable the setting on computers it manages.

If you'd rather leave Developer Mode off, you can create the link from an administrator's Command Prompt. Step 3 below says how. You only need these permissions to create the link, not to use it.

## Link the file once

1. Find the shared Word document in File Explorer. For SharePoint, [sync the document library](https://support.microsoft.com/en-us/onedrive/sync/sharepoint-training/sync-sharepoint-files-and-folders) first. You need a local file path and permission to edit the document. Right-click the file and choose [**Always keep on this device**](https://support.microsoft.com/en-us/onedrive/save-disk-space-with-onedrive-files-on-demand-for-windows). Wait for OneDrive to finish syncing.
2. Copy the file's path. On Windows 11, right-click the file and choose **Copy as path**. On Windows 10, hold **Shift** while you right-click. The copied path already has quotation marks around it.
3. Open your local manuscript folder in VS Code and choose **Terminal → New Terminal**. VS Code usually opens PowerShell, which has no `mklink` command, so open the menu beside the terminal's **+** button and choose **Command Prompt**. The prompt shows the folder you're in. Check that it's where you want `paper.md`. Without Developer Mode, open **Command Prompt** from the Start menu with **Run as administrator** instead, and go to your folder with `cd /d "C:\path\to\your\folder"`.
4. If a file called `paper.docx` is already in the folder, check what it contains before proceeding. Then type `mklink paper.docx` followed by a space, paste the path and press Enter.

The finished command looks like this. Your path will differ.

```bat
mklink paper.docx "C:\Users\alex\OneDrive - Example\Shared Documents\paper.docx"
```

In the same Command Prompt, run `dir paper.docx`. The line for the link should say `<SYMLINK>` and show the shared file's path in square brackets. PowerShell's `dir` doesn't show it that way. The first name in the command is the link's own name. It should match your manuscript, so use `paper.docx` for `paper.md` even if the shared file is called `Team draft.docx`.

## Keep the link out of Git

Add this line to the project's `.gitignore` before staging the link.

```gitignore
*.docx
```

Run `git check-ignore -v paper.docx` in the repository to see which rule matches. If Git already tracks that path, an ignore rule alone won't stop tracking it. Check `git ls-files -- paper.docx` before committing.

Commit the Markdown, bibliography and supporting files as usual. Each collaborator who works in Markdown can create their own link to their local sync folder. Git won't back up the ignored Word file. Keep any Word versions you need separately.

## Import, edit and update the shared file

1. **Import the shared draft.** In VS Code's Explorer, right-click the linked `paper.docx` and choose **Export to Markdown**. On a first import, look for `paper.md` beside the link. If a bibliography opens too, switch back to the Markdown tab. If your manuscript already exists, choose **New Name** to keep your draft and check the [bibliography destination](review.md#shared-bibliographies).
2. **Edit in Markdown.** If you imported under a new name, [compare drafts](review.md#bring-back-a-reviewers-copy) and reconcile the changes in `paper.md`. Exporting from `paper-reviewed.md` would target `paper-reviewed.docx`, bypassing your link. Use [annotations](review.md#propose-an-edit) for suggestions your coauthors should be able to accept or reject. Save the manuscript and bibliography.
3. **Check for newer Word edits.** Ask coauthors to pause editing, save and close the document. Close it in Word on your own computer too, because Word on Windows locks a document while it's open. Wait for sync. If anyone changed it, import the linked file under a fresh name and [compare it with the draft you shared](review.md#bring-back-a-reviewers-copy). Bring the changes you want into `paper.md`. Export rebuilds the body from Markdown and can overwrite changes that exist only in Word.
4. **Update the shared copy.** Save a snapshot of the Markdown you're sending. From `paper.md`, choose **Export → Export to Word → Replace Target**. This gives the shared copy the default styles and what your YAML block sets. To keep fonts, headers or page numbers set in Word, choose **Export to Word with Template** instead, pick the linked `paper.docx`, then choose **Replace Target**. Wait for OneDrive to finish, then open the existing sharing link and verify your edit before inviting coauthors back in.

### Which export option should I choose?

With [`manuscriptMarkdown.exportToWordExistingFile`](../configuration.md#docx-conversion) set to `ask` (the default), **Export to Word** opens a dialog when the destination is a symlink. Choose **Replace Target** to update the shared file.

| Export choice | Result |
| --- | --- |
| **Replace Target** | Keeps the symlink and updates the shared Word file. |
| **Replace Symlink** | Replaces the local link with an ordinary Word file. The shared document stays unchanged and future exports to that local file won't sync. |
| **New Name** | Choose an unused filename to make a separate proof without touching the shared document. |

If you expected a symlink prompt but see only **Replace**, cancel and check the link and filenames. If the extension says it can't write to the file or asks you to choose a save location, choose **Cancel**, close the document in Word and export again.

### Use Replace Target without asking

In VS Code, open **Preferences: Open Workspace Settings (JSON)** from the Command Palette and set the following option in the workspace settings.

```json
{
  "manuscriptMarkdown.exportToWordExistingFile": "replace"
}
```

With `replace`, Word and PDF exports automatically choose **Replace Target** if the linked file is inside the manuscript folder or any open workspace folder. If the synced file lives elsewhere, VS Code still asks. To skip that prompt for this project, use **File → Add Folder to Workspace…** to add the synced project folder, then set `replace` in that workspace.

This also overwrites ordinary Word and PDF outputs without asking. Keep checking for newer Word edits before each export. To restore the prompt, switch back to `ask`.

### Update the shared file from the command line

After checking for coauthors' edits and closing the document in Word, run this from the folder containing `paper.md` and the `paper.docx` link.

```sh
manuscript-markdown paper.md --replace-target
```

The [CLI](../cli.md#markdown-to-docx) updates the shared document without prompting, even outside the workspace. If the link is missing or broken, the command stops. **Avoid `--force` here.** It replaces the link with a local file and leaves the shared copy unchanged.

To keep fonts, headers or page numbers set in the shared copy, add `--template paper.docx`.

## If the shared file stops updating

- **`mklink` says "You do not have sufficient privilege to perform this operation."** Turn on Developer Mode or use an administrator's Command Prompt, as described under [Allow symlinks](#allow-symlinks).
- **`mklink` is not recognized.** You're in PowerShell. Switch to Command Prompt.
- **`mklink` says "Cannot create a file when that file already exists."** In Command Prompt, inspect the existing file with `dir paper.docx`. If it's already the right link, you're done. If it's a regular file, preserve any edits before moving it aside and recreating the link.
- **Export can't write to the file.** Close the document in Word, wait for OneDrive to finish syncing and export again.
- **The Word file moved or was renamed.** In Command Prompt, run `dir paper.docx` and check the path in square brackets. Locate the new target in File Explorer. If the line says `<SYMLINK>`, run `del paper.docx` to delete the link without touching the shared file, then recreate it using the new path. Verify that the file opens before exporting.
- **The web copy is stale.** Check OneDrive's sync status and confirm that the local file is still a link. If someone has edited the web copy, reconcile the drafts before exporting again.

To see who edited the shared document, or to go back to an earlier version, see [Check who changed what and when](onedrive-sharepoint.md#check-who-changed-what-and-when).
