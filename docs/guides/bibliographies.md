# Managing bibliographies and Zotero

You have a collection in Zotero and want to cite it in `paper.md`. Start by [exporting the collection once](#start-with-a-zotero-collection). After that, [adding a new source](#add-one-new-source) and [correcting an existing one](#sync-corrections-from-zotero) are different tasks.

If you already have a `.bib` file, keep it. If you’re starting from scratch, [try a two-file paper](research-paper.md#document-structure) first. You can write, preview and export citations without running Zotero.

## Choose where to make corrections

Suppose a coauthor fixes a publication year. Where did they fix it? That determines which way the correction should travel.

| What changed | What to do | What gets written |
| --- | --- | --- |
| A record in Zotero | [Sync Bibliography from Zotero](#sync-corrections-from-zotero) | Matching entries in your `.bib` file |
| A new item in Zotero | [Export that item and add its entry](#add-one-new-source) | One new entry in your `.bib` file |
| A new entry in your `.bib` file | [Push Bibliography to Zotero](#push-a-bibliography-to-zotero) with **Add** | New items and collection memberships in Zotero |
| A correction in your `.bib` file | Push with **Add and Update** after reviewing the proposed changes | Also replaces differing fields on matched Zotero items |
| The journal’s citation style | Run **Set Citation Style** in the manuscript | The `csl:` setting in `paper.md` |

**If both copies changed, compare them first.** Sync can replace your local edits. Push with updates can replace a colleague’s work in Zotero. Neither command merges competing edits to a field. Agree on the correct value and where the team will maintain it.

## Start with a Zotero collection

1. Open the folder containing `paper.md` in VS Code. In Zotero, find the collection for this paper. For a team paper, use the collection in the [shared group library](#work-with-coauthors).
2. Right-click the collection and choose **Export Collection…**. Choose **BibTeX**, use UTF-8 and leave file attachments out. Save as `paper.bib` beside `paper.md`. If that file already exists, export to a different name and [bring in only the missing entries](#add-one-new-source). See [Zotero’s export instructions](https://www.zotero.org/support/kb/exporting).
3. Open `paper.bib`. Each entry begins with a type and a citation key. In `@book{chen2024,`, the key is `chen2024`. Your exported keys will differ.
4. In `paper.md`, type `[@` and choose a key from the suggestions. Check that the citation has a closing bracket. For example, `[@chen2024, p. 6]` cites page 6.
5. Open the preview to the side. Check the author and year or citation number, then hover over the citation to see the entry. The bibliography lists the works you cite. You can keep other sources in the file.

The matching filenames pair the files automatically. If the manuscript already has a `bibliography:` setting, check it first. To use one file for several manuscripts, set `bibliography:` in each manuscript’s opening YAML block. This example uses APA and a file in a subfolder called `sources`.

```yaml
---
bibliography: sources/references.bib
csl: apa
---
```

Keep just one opening block. In VS Code, Ctrl-click the path (Cmd-click on Mac) to check which file it opens. See [how VS Code finds the bibliography](../language-server.md#bib-file-pairing).

## Add one new source

**Sync works on entries already in the file.** If you add a book to Zotero today, running Sync alone won’t make it appear in the citation suggestions.

1. In Zotero, right-click the new reference and choose **Export Item…** (**Export Items…** for several references). Export as BibTeX to a temporary file such as `new-source.bib`.
2. Check whether the work is already in `paper.bib` by DOI or title. If so, use its existing key. Otherwise copy the complete entry, from `@` through the closing brace, to the end of `paper.bib` on a new line.
3. Check that the new key is unique. If two different works share a key, give the new entry a distinct key before citing it. Changing an existing key also requires updating every manuscript that cites it.
4. Save `paper.bib`. Type `[@` in the manuscript and select the new key. [Sync](#sync-corrections-from-zotero) to link the entry to Zotero for use in Word.

If you have the source in front of you, you can enter it directly instead. From the manuscript’s **Bibliography** menu (the book icon), choose **Add Journal Article (@article)** or the appropriate type. Type a key, press Tab to fill in the fields and save. Include a DOI when available to help Zotero matching.

## Sync corrections from Zotero

Use this after correcting a record in Zotero or to connect an existing BibTeX entry to its library item. **Sync checks the whole bibliography against a library**, even if you originally exported only one collection. If [Better BibTeX automatically exports to this file](#if-you-use-better-bibtex), separate the files first.

1. Save any pending edits to your `.bib` file. Make a backup, then open the working file in a local VS Code window. Use plain UTF-8 without a byte-order mark.
2. Start Zotero on the same computer. In **Settings → Advanced → Miscellaneous**, enable **Allow other applications on this computer to communicate with Zotero**.
3. Open the VS Code Command Palette (`Ctrl+Shift+P` or `Cmd+Shift+P` on Mac). Run **Sync Bibliography from Zotero** and select the library that owns the records.
4. If changes are proposed, check the counts of links and field updates. Choose **Update** to write them. If the numbers look wrong, cancel and check the file and library.
5. Choose **Show Details** to see the report. Check the changed entries against your saved copy. For example, a corrected year should appear in the `year` field while your original citation key stays the same. Preview the manuscript again.

A linked entry carries `zotero-key` and `zotero-uri`. Keep those fields. They identify the Zotero record, while the key in `[@chen2024]` identifies the entry in your file. For example, if the year changes from 2024 to 2025, `[@chen2024, p. 6]` now reads “(Chen, 2025, p. 6)” in APA. Leave the key alone so all existing citations still work.

### When an entry doesn’t link

In VS Code, open **View → Output** and select **Manuscript Markdown: Zotero**. Find the citation key and read the reason before making changes.

| Report | Next step |
| --- | --- |
| Unmatched | Check the library, DOI and title. **Open Unmatched** opens the generated `paper-unmatched.bib` when available. Check for existing records before importing missing works into Zotero with **File → Import**. Run Sync again. |
| Ambiguous | Several records could match. Check for duplicates or add a verified identifier, then retry. |
| Conflict | Check the stored Zotero identity and identifiers against the intended item. A personal and a group copy can have different identities. Keep the original entry until you know which one to use. |

Only unmatched entries go into the generated file. Ambiguous and conflicting entries stay in the report. If Sync reports that **My Library** has no account ID, sign in to Zotero on this computer or choose the group library that holds the records. For connection, encoding or unsaved-file errors, see [sync messages](../ui.md#sync-bibliography-from-zotero).

## Push a bibliography to Zotero

Use this when the manuscript’s `.bib` file is the copy your team maintains. Push requires Zotero 10 or later, the same [local connection](#sync-corrections-from-zotero) as Sync and a destination collection. Create the collection in Zotero first if needed.

1. Save and open the `.bib` file. Run **Push Bibliography to Zotero** from the Command Palette.
2. Start with **Add** to put works in the collection without replacing existing bibliographic fields. Use **Add and Update** only when you intend to replace differing values on matched records. Fields missing from your file are left alone.
3. Select the library and collection. Review the proposed creations, additions, updates and skipped entries. The output channel has the full plan for long lists. **Push considers the whole file**, including uncited entries.
4. Choose **Push** only if the plan is right. Zotero may ask you to authorize the write. Choose **Always Allow** only if you want VS Code to retain permission for future pushes. There’s no undo for these changes. Check **Show Details** for skipped or partially completed work before retrying.

Push doesn’t add Zotero identity fields to your file. If you need live Word links afterward, review what [Sync](#sync-corrections-from-zotero) would change before accepting any metadata updates. See [matching and update rules](../zotero-roundtrip.md#pushing-a-bibliography-to-zotero) or [preview a push from the CLI](../cli.md#zotero).

## Work with coauthors

- **Choose a group library from the start.** A group member can refresh citations linked to that group. A personal-library link may display correctly for a colleague using the data embedded in Word but fail to pick up later corrections. Selecting a group during Sync won’t automatically move personal records into it.
- **Share the manuscript and bibliography together.** Keep relative paths consistent and agree who will run Sync or Push. Review changes to the `.bib` file along with the manuscript.
- **When sending Word files**, export again after syncing. Word’s Zotero **Refresh** uses linked library records. It doesn’t read your local `.bib`. An imported Zotero document usually already has links. See [Word and Zotero](../zotero-roundtrip.md#the-roundtrip-workflow) and [how to protect a shared bibliography during review](review.md#shared-bibliographies).

## If you use Better BibTeX

[Better BibTeX’s Keep updated option](https://retorque.re/zotero-better-bibtex/exporting/auto/) regenerates the exported file when the collection changes. Treat that file as generated. Hand edits and links written by Sync can disappear on the next export.

For a bibliography you edit or sync, use a separate file such as `paper.bib` and direct automatic exports to `zotero-export.bib`. If automation already targets `paper.bib`, remove that job in Better BibTeX’s **Automatic exports** preferences before editing. Clearing **Keep updated** on a later export leaves the old job in place.
