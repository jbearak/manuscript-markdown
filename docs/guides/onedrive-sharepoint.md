# Work on a shared Word file with OneDrive or SharePoint

Your coauthors can keep opening the same Word link while you edit Markdown in a Git project. A **symbolic link** (symlink) puts the shared `paper.docx` beside `paper.md`, and **Replace Target** updates the shared file when you export.

Follow the guide for your computer.

- [Mac](onedrive-sharepoint-mac.md)
- [Windows](onedrive-sharepoint-windows.md). We have only tested this workflow on Mac.

## Check who changed what and when

Keeping the same shared document lets you use [version history in OneDrive](https://support.microsoft.com/en-us/onedrive/restore-a-previous-version-of-a-file-stored-in-onedrive) or [SharePoint](https://support.microsoft.com/en-us/sharepoint/documents-and-library/restore-a-previous-version-of-an-item-or-file-in-sharepoint) alongside Git. In OneDrive or SharePoint on the web, select the document and choose **Version history** from its menu. Where version history is available, you can see who saved a version and when, then open an earlier version to inspect its tracked changes.

An individual Word revision can also carry a name and time. Turn on the `trackedChangeAttribution` [setting](../configuration.md#docx-conversion) to keep them on import. For example, `{++apples++}{@Alex Kim (2025-04-01 09:08)}` records who added “apples” and when. Keep the [attribution](../criticmarkup.md#change-attribution) with the change when copying or editing it in Markdown. Export restores those details in Word.

You can still write `{++apples++}`. Word displays the export author for that insertion. Import recognizes the name supplied by export and leaves the Markdown plain. If another tool removes the document’s custom properties or renumbers the revisions, import may have to treat the displayed name as the original author.

Keep a copy of the reviewed DOCX if you need an independent record. [Comment attribution](../criticmarkup.md#comment-text) is stored separately.
