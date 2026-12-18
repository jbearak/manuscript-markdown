# Work on a shared Word file with OneDrive or SharePoint on Mac

Your coauthors can keep opening the same Word link while you edit Markdown in a Git project. A **symbolic link** (symlink) puts the shared `paper.docx` beside `paper.md` in VS Code’s Explorer. The Word file itself stays in the folder OneDrive syncs.

The key choice is **Replace Target** when you export to Word. It writes through the link to the shared document. Before you do that, bring back any edits made in Word.

## Link the file once

1. Find the shared Word document in Finder. For SharePoint, [sync the document library](https://support.microsoft.com/en-us/onedrive/sync/sharepoint-training/sync-sharepoint-files-and-folders) first. You need a local file path and permission to edit the document. If the file is online-only, [download it or choose **Always Keep on This Device**](https://support.microsoft.com/en-us/onedrive/save-disk-space-with-onedrive-files-on-demand-for-mac). Wait for OneDrive to finish syncing.
2. Open your local manuscript folder in VS Code. Choose **Terminal → New Terminal** (or open the Mac Terminal app in your project folder) and run `pwd` to check that you’re in the folder where you want `paper.md`. If a file called `paper.docx` is already there, check what it contains before proceeding. You can try this in an empty folder first.
3. Type `ln -s` followed by a space. **Don’t press Return yet.** [Drag the Word file from Finder into Terminal](https://support.apple.com/guide/terminal/drag-items-into-a-terminal-window-trml106/mac). Terminal inserts its path, including any spaces. Type a space and a period, then press Return.

The finished command looks like this. Your path will differ. The final dot means “put the link in the current folder” and keeps the Word filename.

```sh
ln -s "/Users/alex/Library/CloudStorage/OneDrive-Example/Shared Documents/paper.docx" .
```

Run `ls -l paper.docx`. The arrow should point to the shared file. If the shared file is called `Team draft.docx` but your manuscript is `paper.md`, use `paper.docx` **instead of the final dot** when creating the link. That gives the link a local name without renaming the shared file.

## Keep the link out of Git

Add this line to the project’s `.gitignore` before staging the link.

```gitignore
*.docx
```

Run `git check-ignore -v paper.docx` in the repository to see which rule matches. If Git already tracks that path, an ignore rule alone won’t stop tracking it. Check `git ls-files -- paper.docx` before committing.

Commit the Markdown, bibliography and supporting files as usual. Each collaborator who works in Markdown can create their own link to their local sync folder. Git won’t back up the ignored Word file. Keep any Word versions you need separately.

## Import, edit and update the shared file

1. **Import the shared draft.** In VS Code’s Explorer, right-click the linked `paper.docx` and choose **Export to Markdown**. On a first import, look for `paper.md` beside the link. If a bibliography opens too, switch back to the Markdown tab. If your manuscript already exists, choose **New Name** to keep your draft and check the [bibliography destination](review.md#shared-bibliographies).
2. **Edit in Markdown.** If you imported under a new name, [compare drafts](review.md#bring-back-a-reviewers-copy) and reconcile the changes in `paper.md`. Exporting from `paper-reviewed.md` would target `paper-reviewed.docx`, bypassing your link. Use [annotations](review.md#propose-an-edit) for suggestions your coauthors should be able to accept or reject. Save the manuscript and bibliography.
3. **Check for newer Word edits.** Ask coauthors to pause editing, save and close the document. Wait for sync. If anyone changed it, import the linked file under a fresh name and [compare it with the draft you shared](review.md#bring-back-a-reviewers-copy). Bring the changes you want into `paper.md`. Export rebuilds the body from Markdown and can overwrite changes that exist only in Word.
4. **Update the shared copy.** Save a snapshot of the Markdown you’re sending. From `paper.md`, choose **Export → Export to Word → Replace Target**. Wait for OneDrive to finish, then open the existing sharing link and verify your edit before inviting coauthors back in.

### Which export option should I choose?

With [`manuscriptMarkdown.exportToWordExistingFile`](../configuration.md#docx-conversion) set to `ask` (the default), **Export to Word** opens a dialog when the destination is a symlink. Choose **Replace Target** to update the shared file.

| Export choice | Result |
| --- | --- |
| **Replace Target** | Keeps the symlink and updates the shared Word file. |
| **Replace Symlink** | Replaces the local link with an ordinary Word file. The shared document stays unchanged and future exports to that local file won’t sync. |
| **New Name** | Choose an unused filename to make a separate proof without touching the shared document. |

If you expected a symlink prompt but see only **Replace**, cancel and check the link and filenames. If the extension asks for file access, select the original synced document in Finder.

### Use Replace Target without asking

In VS Code, open **Preferences: Open Workspace Settings (JSON)** from the Command Palette and set the following option in the workspace settings.

```json
{
  "manuscriptMarkdown.exportToWordExistingFile": "replace"
}
```

With `replace`, Word and PDF exports automatically choose **Replace Target** if the linked file is inside the manuscript folder or any open workspace folder. If the synced file lives elsewhere, VS Code still asks. To skip that prompt for this project, use **File → Add Folder to Workspace…** to add the synced project folder, then set `replace` in that workspace.

This also overwrites ordinary Word and PDF outputs without asking. Keep checking for newer Word edits before each export. To restore the prompt, switch back to `ask`.

### Update the shared file from Terminal

After checking for coauthors’ edits, run this from the folder containing `paper.md` and the `paper.docx` link.

```sh
manuscript-markdown paper.md --replace-target
```

The [CLI](../cli.md#markdown-to-docx) updates the shared document without prompting, even outside the workspace. If the link is missing or broken, the command stops. **Avoid `--force` here.** It replaces the link with a local file and leaves the shared copy unchanged.

## Check who changed what and when

Keeping the same shared document lets you use [version history in OneDrive](https://support.microsoft.com/en-us/onedrive/restore-a-previous-version-of-a-file-stored-in-onedrive) or [SharePoint](https://support.microsoft.com/en-us/sharepoint/documents-and-library/restore-a-previous-version-of-an-item-or-file-in-sharepoint) alongside Git. In OneDrive or SharePoint on the web, select the document and choose **Version history** from its menu. Where version history is available, you can see who saved a version and when, then open an earlier version to inspect its tracked changes.

An individual Word revision can also carry a name and time. Turn on the `trackedChangeAttribution` [setting](../configuration.md#docx-conversion) to keep them on import. For example, `{++{by=Alex Kim;at=2025-04-01T09:08:07Z}apples++}` records who added “apples” and when. Keep the [revision header](../criticmarkup.md#revision-headers) with the change when copying or editing it in Markdown. Export restores those details in Word.

You can still write `{++apples++}`. Word displays the export author for that insertion. Import recognizes the name supplied by export and leaves the Markdown plain. If another tool removes the document’s custom properties or renumbers the revisions, import may have to treat the displayed name as the original author.

Keep a copy of the reviewed DOCX if you need an independent record. [Comment attribution](../criticmarkup.md#comment-text) is stored separately.

## If the shared file stops updating

- **Terminal says “File exists.”** Inspect the existing path with `ls -l paper.docx`. If it’s already the right link, you’re done. If it’s a regular file, preserve any edits before moving it aside and recreating the link.
- **The Word file moved or was renamed.** Check the path after the arrow. Locate the new target in Finder and recreate the link using the new path. Verify that the file opens before exporting.
- **The web copy is stale.** Check OneDrive’s sync status and confirm that the local file is still a link. If someone has edited the web copy, reconcile the drafts before exporting again.
