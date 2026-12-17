# Review a draft with a Word coauthor

Keep one working manuscript, `paper.md`, and give each returned Word file its own name. This way you can compare the two drafts even if you both edited the same paragraph.

## Propose an edit

Typing directly in Markdown changes the text immediately. To give your coauthor a choice, select the old wording, choose **Markdown Annotations → Substitution** and type the replacement where the cursor lands, between `~>` and `~~}`. To ask a question about a phrase, select it and choose **Comment**. You can also type the markup yourself.

```markdown
We counted {~~18~>24~~} visits to the {==south garden==}{>>Check the site name.<<}
```

Use **Next Change** (`Alt+Shift+J`) and **Previous Change** (`Alt+Shift+K`) to move between annotations. In the preview, **All Markup** shows both counts. **Simple Markup** shows 24 with a margin bar. **No Markup** shows 24 without the bar. **Original** shows 18. Comments remain in all four views.

## Send the draft

1. Save the manuscript and its bibliography. Choose **Export → Export to Word**. If asked about an existing file, choose **New Name** to keep it.
2. Send the `.docx`. Ask the reviewer to turn on **Review → Track Changes** before editing and to leave questions as comments. They can accept or reject your suggestions in Word.
3. Keep the draft you sent. Changes made with tracking off come back as ordinary text. A comparison with that draft will show them.

Use [PDF](../converter.md#export-to-pdf) for a page proof. It shows tracked insertions and deletions and omits comments. Selecting **No Markup** in the preview won’t produce a clean export.

## Bring back a reviewer’s copy

1. Create an empty `review` folder inside your project. Save the returned file there as `paper-reviewed.docx`. In VS Code’s Explorer, right-click it and choose **Export to Markdown**. If there’s a conflict, choose **New Name** and use the new name throughout the steps below. **Cancel if a prompt names a bibliography outside the review folder**, even after you choose a new name. See [shared bibliographies](#shared-bibliographies) below. Read any conversion warnings.
2. Open the newly imported Markdown file (normally `paper-reviewed.md`). If its bibliography opened alongside it, switch back to the Markdown tab.
3. In Explorer, right-click `paper.md` and choose **Select for Compare**. Right-click the newly imported file and choose **Compare with Selected**. The left side is your working draft and the right side is the returned text. Check both ordinary edits and marked suggestions.
4. Copy the changes you want into `paper.md`. For each new citation, copy its entry into `paper.bib` or your [shared bibliography](../specification.md#bibtex-companion-file). Check that the key still identifies the same work and keep any `zotero-key` and `zotero-uri` fields.
5. Preview `paper.md` and check the citations. Export again only after you’ve brought back the edits. **Replacing a Word file replaces its text, even when export reuses its styling.**

For a [paper in several files](research-paper.md#bringing-word-edits-back), compare the section files too. An imported parent can point to `intro.imported.md` while your working parent still points to `intro.md`.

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

To remove the whole discussion, replace that example with `south garden`. If your comments use IDs, see [overlapping comments](../criticmarkup.md#overlapping-comments) before removing markers. To keep the review history, save a copy before removing annotations.
