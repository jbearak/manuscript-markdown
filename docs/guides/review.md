# Review a draft with a Word coauthor

Keep a copy of the text you send. Comparing that copy with the returned draft helps you spot the reviewer’s edits even if you’ve kept writing.

## Propose an edit

Typing directly in Markdown changes the text immediately. To give your coauthor a choice, select the old wording, choose **Markdown Annotations → Substitution** and type the replacement where the cursor lands, between `~>` and `~~}`. To ask a question about a phrase, select it and choose **Comment**. You can also type the markup yourself.

```markdown
We counted {~~18~>24~~} visits to the {==south garden==}{>>Check the site name.<<}
```

Use **Next Change** (`Alt+Shift+J`) and **Previous Change** (`Alt+Shift+K`) to move between annotations. In the preview, **All Markup** shows both counts. **Simple Markup** shows 24 with a margin bar. **No Markup** shows 24 without the bar. **Original** shows 18. Comments remain in all four views.

Sharing a single cloud document instead of exchanging attachments? Use a OneDrive or SharePoint link on [Mac](onedrive-sharepoint-mac.md) or [Windows](onedrive-sharepoint-windows.md).

## Send the draft

1. Save the manuscript, its bibliography and any included sections. Copy `paper.md` to `paper-sent.md`. Keep copies of the bibliography and section files as they are now, too.
2. From `paper.md`, choose **Export → Export to Word**. If asked about an existing file, choose **New Name** to keep it.
3. Send the `.docx`. Ask the reviewer to turn on **Review → Track Changes** before editing and to leave questions as comments. Keep writing in `paper.md` and leave `paper-sent.md` unchanged.

Use [PDF](../converter.md#export-to-pdf) for a page proof. It shows tracked insertions and deletions and omits comments. Selecting **No Markup** in the preview won’t produce a clean export.

## Bring back a reviewer’s copy

If your paper is in a Git repository, the quickest way is to have import [put the edits in your files](research-paper.md#bringing-word-edits-back), then look through what changed. To compare the two versions by hand instead, follow these steps.

1. Create an empty `review` folder inside your project. Save the returned file there as `paper-reviewed.docx`. In VS Code’s Explorer, right-click it and choose **Export to Markdown**. If there’s a conflict, choose **New Name** and use the new name throughout the steps below. **Cancel if a prompt names a bibliography outside the review folder**, even after you choose a new name. See [shared bibliographies](#shared-bibliographies) below. Read any conversion warnings.
2. Open the newly imported Markdown file (normally `paper-reviewed.md`). If its bibliography opened alongside it, switch back to the Markdown tab.
3. In Explorer, right-click `paper-sent.md` and choose **Select for Compare**. Right-click the newly imported file and choose **Compare with Selected**. The left side is the draft you sent and the right side is the returned text. Check both ordinary edits and marked suggestions. If every paragraph looks changed, your draft wraps its lines and import doesn't. Copy the Word file you sent into a folder of its own, import it there with the same precautions, and compare the two imports.
4. Apply each change you want to your current `paper.md`. If you both edited a sentence, combine the edits by hand. For example, if you changed 18 visits to 24 and the reviewer corrected “south” to “north”, keep 24 and change only the garden name. For each new citation, copy its entry into `paper.bib` or your [shared bibliography](../specification.md#bibtex-companion-file). Check that the key still identifies the same work and keep any `zotero-key` and `zotero-uri` fields.
5. Preview `paper.md` and check the citations. Export again only after you’ve brought back the edits. **Replacing a Word file replaces its text, even when export reuses its styling.**

If you skipped the copy, recover the sent draft from [version history](../intro.md#getting-back-earlier-text) or import the original Word attachment into a separate folder using the same precautions. Without that draft, a difference could be your own later edit.

For a [paper in several files](research-paper.md#bringing-word-edits-back), compare each returned section with its saved copy. The imported parent can point to `intro.imported.md` while your working parent still points to `intro.md`.

### Shared bibliographies

A Word file can remember a `bibliography:` path. **New Name** changes the Markdown filename, but the extension still follows that path. For a relative path, the extension looks beside the imported Markdown first and then at the workspace root. If `review/paper.bib` is missing, even `bibliography: paper.bib` can select your project’s existing `paper.bib`. An absolute path or a path starting with `../` can also lead back to your working file.

If the dialog names a bibliography outside `review`, cancel and use the [CLI](../cli.md) from the folder containing `paper-reviewed.docx`. Choose an unused output name.

```sh
manuscript-markdown paper-reviewed.docx --output returned
```

The CLI writes `returned.md` and, when there’s citation data, `returned.bib`. The imported Markdown can still name the original bibliography. Set `bibliography: returned.bib` in the imported copy before previewing it. Compare the two bibliographies before copying entries.

## Accept, reject or reply in Markdown

The extension has no Accept or Reject button. Use Word’s Review tab for those commands, or edit the Markdown directly. For a simple edit, replace the entire marked span with the text you want to keep. To remove a span, delete its contents and delimiters together.

| Suggestion | Accept | Reject |
| --- | --- | --- |
| `{~~18~>24~~}` | Keep `24` | Keep `18` |
| `{++weekly++}` | Keep `weekly` | Remove the span |
| `{--daily--}` | Remove the span | Keep `daily` |

To reply, put a second comment immediately after the comment on the selected text.

```markdown
{==south garden==}{>>Check the site name.<<}{>>Confirmed against the field notes.<<}
```

When a discussion is settled, put the cursor in the comment or its highlighted text and choose **Markdown Annotations → Resolve or Reopen Comment**. This adds `{x}` before the comment, and Word shows the thread as resolved. Choose the command again to reopen it. With formatting between the text and its comment, as in `**{==south garden==}**{>>Check<<}`, put the cursor in the comment.

```markdown
{==south garden==}{x}{>>Check the site name.<<}{>>Confirmed against the field notes.<<}
```

To remove the whole discussion, replace that example with `south garden`. If your comments use IDs, see [overlapping comments](../criticmarkup.md#overlapping-comments) before removing markers. To keep the review history, save a copy before removing annotations.
