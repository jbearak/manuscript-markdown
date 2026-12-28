# Zotero Citation Roundtrip

This guide covers the full roundtrip workflow for Zotero citations: importing a Word document, editing in Markdown, and exporting back to a DOCX that Zotero can manage. For a quick reference of all converter features, see [DOCX Converter](converter.md).

For a step-by-step walkthrough starting with your library, see [Managing bibliographies and Zotero](guides/bibliographies.md).

## Choose the direction

| What you have | What to do |
| --- | --- |
| A Word file with Zotero citations | [Import the document](#the-roundtrip-workflow). The bibliography already carries Zotero identities. You can skip sync. |
| A manuscript with no bibliography yet | [Create a small BibTeX file](guides/research-paper.md#document-structure). You can format citations without a running Zotero library. |
| Existing BibTeX entries and newer details in Zotero | [Sync Bibliography from Zotero](#syncing-a-bibliography-from-zotero) updates entries already in the file. It doesn’t download an entire collection. |
| A curated `.bib` file you want in Zotero | [Push Bibliography to Zotero](#pushing-a-bibliography-to-zotero) adds items to a collection. Review the plan before updating existing items. |

To change how citations look, [choose a CSL style](ui.md#set-citation-style). You don’t need to sync or push for that. [Troubleshoot citation formatting](#troubleshooting)

## The Roundtrip Workflow

The converter preserves Zotero citation identity through the entire cycle:

```text
  DOCX (with Zotero citations)
    │
    ▼
  Export to Markdown
    ├── article.md    (text + [@citations] + YAML frontmatter)
    └── article.bib   (BibTeX with Zotero identity fields)
    │
    ▼
  Edit in VS Code
    (add, remove, reorder citations; revise text)
    │
    ▼
  Export to Word
    └── article.docx  (Zotero field codes + formatted bibliography)
```

At each step:

1. **DOCX → Markdown**: Zotero field codes are parsed, in the body, footnotes and endnotes alike. Each cited item gets one key, wherever it's cited, and its item key and URI are saved to BibTeX. Citation text becomes `[@key]` syntax. Document preferences (CSL style, locale, Zotero note type) become YAML frontmatter.
2. **Editing**: You work with standard Pandoc citation syntax in Markdown. The BibTeX file holds the Zotero metadata alongside the bibliographic data.
3. **Markdown → DOCX**: Citations are reconstructed as Zotero `ADDIN ZOTERO_ITEM` field codes. The CSL style formats visible citation text and bibliography. Document preferences are written back so Zotero recognizes the file.

## Editing Citations in Markdown

Citations use [Pandoc citation syntax](https://pandoc.org/chunkedhtml-demo/8.20-citation-syntax.html):

| Syntax | Meaning |
|--------|---------|
| `[@smith2020]` | Single citation |
| `[@smith2020; @jones2021]` | Grouped citation (one Zotero field) |
| `[@smith2020, p. 20]` | Citation with page locator |
| `[@smith2020, pp. 20-25]` | Citation with page range |
| `[@smith2020, chap. 3]` | Citation with another locator term |
| `[@smith2020, p. 20, emphasis added]` | Citation with a locator and a suffix |
| `[e.g., @smith2020; @jones2021]` | Citation with prefix |

**Grouped citations**: Semicolons group multiple references into a single Zotero field code. When Zotero manages the exported document, it treats `[@smith2020; @jones2021]` as one citation cluster — the same as if you had inserted both references together in Word.

**Locators**: Page numbers and other locators are written in the Markdown citation, not in the BibTeX file. This matches how Zotero handles them — a locator belongs to a specific citation instance, not to the bibliographic entry itself. The text after a key's comma is read as Pandoc reads it: a locator term, then the locator, then a suffix. The terms are Pandoc's English ones, from CSL's en-US locale, singular or plural, abbreviated or not:

| Zotero label | Terms |
|--------------|-------|
| Appendix | `app.`\* |
| Book | `bk.`, `bks.`, `book`, `books` |
| Chapter | `chap.`, `chaps.`, `chapter`, `chapters`, `c.`, `cc.`, `ch.`\* |
| Column | `col.`, `cols.`, `column`, `columns` |
| Figure | `fig.`, `figs.`, `figure`, `figures` |
| Folio | `fol.`, `fols.`, `folio`, `folios` |
| Issue | `no.`, `nos.`, `issue`, `issues` |
| Line | `l.`, `ll.`, `line`, `lines` |
| Note | `n.`, `nn.`, `note`, `notes` |
| Opus | `op.`, `opp.`, `opus`, `opera` |
| Page | `p.`, `pp.`, `page`, `pages`, or none before a number, as `[@smith2020, 20]` |
| Paragraph | `para.`, `paras.`, `paragraph`, `paragraphs`, `¶`, `¶¶` |
| Part | `pt.`, `pts.`, `part`, `parts` |
| Rule | `r.`\* |
| Section | `sec.`, `secs.`, `section`, `sections`, `§`, `§§` |
| Sub verbo | `s.v.`, `s.vv.`, `sub verbo`, `sub verbis`, `sv.`\* |
| Supplement | `supp.`\* |
| Table | `tbl.`\* |
| Verse | `v.`, `vv.`, `verse`, `verses`, `vrs.`\* |
| Volume | `vol.`, `vols.`, `volume`, `volumes` |

\* Not Pandoc's. Pandoc reads `[@smith2020, ch. 3]` as text, a suffix. Export reads these as their labels for compatibility: earlier versions wrote `ch. 3` to the Zotero field as a page locator, which Zotero's citation processor shows as a chapter. For the same reason, an abbreviation that processor reads, as `sec.`, `fig.` or `p.`, before a word with no number in it is read as its label with that word as the locator, as `[@smith2020, sec. A]`, where Pandoc reads text. Pandoc reads `{sec. A}` as a section, and import writes that. These are read only in lower case and before a space. Import writes `chap.`, `s.v.` and `v.` for their labels.

The locator is the words after the term that hold a number or a Roman numeral, with ranges and commas between them, as `pp. 33-35, 38`, and the rest is the suffix, as `, emphasis added` in `[@smith2020, p. 20, emphasis added]`. Text with no term or number first is all suffix, as `[@smith2020, emphasis added]`, and so is text after another word, as `Ch. 2` or `art. 2`.

Braces make the rest a locator, as `[@smith2020, {chap. A to B}]`, and `{}` makes a suffix of what would read as one, as `[@smith2020, {}99 more]`. A backslash before a brace or another backslash makes it text, as `[@smith2020, {p. A\{B}]`, which import writes for a locator with a brace no other closes.

Word shows a suffix as written, a tag such as `<i>` or a straight quote too, but Zotero reads such markup in its field's suffix as formatting, so it shows `<i>sic</i>` in italics once it refreshes the citation. A prefix's tags and quotes are formatted, as before, and so is a tag around a locator's word, as `<sup>2</sup>`, which is part of the locator.

Export writes the locator, its label and the suffix to the Zotero field, and import writes Zotero's label as its abbreviated term, singular or plural as Word shows it, with the suffix after the locator. Pandoc reads another language's terms in a document in that language. Export reads only the English ones.

If a prefix, locator or suffix edited in Word would split the paragraph or change the formatting around the citation, import may join lines or separate punctuation. A warning identifies the citation to check. Import also escapes dollar signs in the surrounding text when they would hide a citation, as in `costs (\$/day) [@a, p. 3, in US$]`.

**Prefixes**: Text before a key, such as `e.g.,` in `[e.g., @smith2020; @jones2021]`, becomes that item's Zotero prefix. Import does the reverse. Export turns off Zotero's "Keep Sources Sorted" for any citation with a prefix, so the keys stay in the order written and the prefix stays in front.

## BibTeX and Zotero Identity

When the converter extracts citations from a Zotero-managed DOCX, it adds two custom fields to each BibTeX entry:

```bibtex
@article{bearak2020unintended,
  author = {Bearak, Jonathan and Popinchalk, Anna and Ganatra, Bela},
  title = {{Unintended pregnancy and abortion by income, region,
            and the legal status of abortion}},
  journal = {The Lancet Global Health},
  volume = {8},
  pages = {e1152--e1161},
  year = {2020},
  doi = {10.1016/S2214-109X(20)30315-6},
  zotero-key = {P5EYVHT4},
  zotero-uri = {http://zotero.org/users/local/ibWt60LF/items/P5EYVHT4},
}
```

- **`zotero-key`**: The 8-character item key that identifies this entry in your Zotero library.
- **`zotero-uri`**: The full Zotero URI, which includes the library type (local, synced user, or group) and the item key.

These fields are what allow the converter to reconstruct Zotero field codes on export. **Do not remove them** if you want the exported DOCX to be Zotero-manageable. Standard BibTeX parsers ignore unknown fields, so these are safe to keep.

All other BibTeX fields (author, title, etc.) are standard CSL-JSON-derived data that Zotero originally embedded in the field code.

Citation key format is configurable — see [Citation Key Formats](converter.md#citation-key-formats).

### Syncing a Bibliography from Zotero

**If you imported linked Word citations, you can skip the initial linking step.** You can still [sync later corrections](guides/bibliographies.md#sync-corrections-from-zotero) into your bibliography.

Here is the problem it solves. Suppose you create a bibliography and you or a colleague imports the `.bib` file into a shared Zotero collection. Then someone edits a reference in Zotero — fixes an author, updates a title. Pressing **Refresh** in Word does nothing.

When Zotero imports a bibliography, it creates a library record for each reference and assigns that record a unique internal identifier. Zotero uses those hidden identifiers — not the title, authors, DOI, or displayed citation — to match citations in Word with records in its library.

A Word document generated from your `.bib` contains the same references, but its citations were generated with self-contained bibliographic data embedded in the document; they are not linked to the records Zotero created at import. Zotero sees them as separate items even though the citations look identical, and Refresh keeps using the metadata embedded in Word.

The command repairs that split in one pass:

1. **It links your entries to Zotero's records.** Each entry gains the `zotero-key`/`zotero-uri` of its library record. Matching proceeds from the strongest evidence to the fallback: existing Zotero identity, Better BibTeX citation key, DOI, ISBN/PMID, then URL. If none resolves an item, the command compares the first normalized word of the title, first author's family or organization name, journal/book title, and year; three of the four must agree after TeX syntax, braces, case, accents, and punctuation are removed. URL and metadata matches are accepted only when they identify exactly one item. Multiple qualifying items are reported as ambiguous rather than guessed. Existing links are preserved, and rerunning the command plans no further changes.
2. **It updates metadata for new and existing links.** Any field Zotero's BibTeX export carries with a different value is rewritten in place, and fields Zotero has that the entry lacks are added. Fields only your `.bib` has are kept — Zotero's export omits plenty of fields Zotero does store, so absence is not evidence of deletion. (`file` is never written; `abstract`/`keywords` are updated when present but never added.)

Regenerate the Word document after syncing and it carries both the updated metadata and the Zotero URIs — so the next time someone edits a reference in Zotero and presses Refresh, Zotero pulls from its library instead of the metadata embedded in the Word document.

Zotero must be running on the same machine, with *Settings → Advanced → Miscellaneous → "Allow other applications on this computer to communicate with Zotero"* checked.

**Entries not found in Zotero round trip.** Entries the command cannot match are exported to `<name>-unmatched.bib` beside the bibliography, each with a comment naming the reason. Import that file into Zotero (*File → Import*), then run the command again: the imported items can match by their new Zotero citation key or other retained metadata. Generated exports carry a SHA-256 checksum of their exact content. The command regenerates or removes an existing export only when the checksum still verifies and there are no unsaved edits. A hand-authored, edited, or older marker-only file at that path is never overwritten or deleted.

**Choose a group library for shared manuscripts.** Group URIs (`http://zotero.org/groups/…`) resolve for every member of the group. My Library URIs (`http://zotero.org/users/<your-id>/…`) resolve only for your own Zotero account — a collaborator's Word falls back to the embedded metadata and stops refreshing those citations, with no visible error. Zotero addresses personal libraries per account; only group libraries have addresses every member can resolve.

See [UI reference](ui.md#sync-bibliography-from-zotero) for the full flow and messages.

### Pushing a Bibliography to Zotero

**Push Bibliography to Zotero** goes the other way: the `.bib` file is what you and your collaborators edit, and Zotero follows it. It needs Zotero 10 or later, whose local API takes writes. My Library works without a Zotero account too; its items then have no address other applications can resolve, so an entry linked by `zotero-uri` is left alone. It has two modes:

- **Add** puts every entry in a collection you choose. An entry whose item is elsewhere in the library is added to the collection; an entry Zotero lacks is created there, with the entry's citation key in Zotero's Citation Key field, so the next push finds it. An item type with no Citation Key field in your Zotero isn't created, since the next push couldn't find the item and would create it again. No existing item's fields change.
- **Add and Update** also makes each matched item say what the entry says: a field whose value differs in Zotero is replaced with the entry's. A field the entry lacks is left alone, because a `.bib` exported from Zotero leaves out fields Zotero keeps.

**Push can't update an item it can only find by title, author and year.** It changes an existing item only when the entry is tied to it by something exact: a stored Zotero link, a citation key the item has stored in Zotero, a DOI, an ISBN or a PMID. An item with no citation key stored in Zotero and no DOI is found only by its title, author and year, or its URL, and push reports such an entry and leaves it alone.

In a library where few items have a stored citation key, that can be many entries: in one 36-item test library, exported from Zotero and pushed back unchanged, 14 entries were left alone this way, and 26 when their DOIs were removed. To push to such items, give each a citation key in its Citation Key field in Zotero and export again, or keep its DOI in both Zotero and the `.bib`. A `Citation Key:` line of Extra isn't enough: an entry with that key alone is left alone (see below), and Zotero moves such a line into an empty Citation Key field whenever push saves the item, so push leaves that item alone too.

What counts as a difference:

- Text is compared after TeX is read, so `Flat{\o}` matches Zotero's Flatø and `271--294` matches 271–294. Curly and straight quotes count as the same, and so do runs of spaces. Zotero's export writes `~` and `^` as `\textasciitilde` and `\textasciicircum`, which read as those characters, and a page range's swung dash (⁓) as `--`. Zotero's rich text is compared as its text: `The {NASA} report` matches `The <span class="nocase">NASA</span> report`, and `On E. coli growth` matches `On <i>E. coli</i> growth`, so an export doesn't strip Zotero's markup.
- Titles and other title-like fields (journal and book titles, series, short titles, and report and thesis types) are compared without regard to case, because BibTeX exports title-case them: `What Is a 'Planned' Pregnancy? {{Empirical}} Data` is Zotero's "What is a 'planned' pregnancy? Empirical data". A change of capitalization alone is not pushed. When a title does change, Zotero gets the entry's capitalization.
- A date matches when the entry's parts agree with Zotero's as far as the entry goes, so `year = 2014` leaves Zotero's 2014-06-01 alone.
- A value Zotero keeps as a line of its Extra field, such as `Series: …`, counts as that field.
- A book's `pages` is its number of pages (`pagetotal` too), and its `number` its number in a series, as Zotero's BibTeX import reads them.
- With both `journal` and `fjournal`, `fjournal` is the journal's full title and `journal` its abbreviation, Zotero's Journal Abbr field, as Zotero's BibTeX import reads them. A `journal` alone that is the item's Journal Abbr, as Zotero's export can write it, leaves the full title alone; when Zotero has both and a lone `journal` is neither, it could be either, so it is left out and reported: give `fjournal` too, or make the change in Zotero. Any `fjournal` but an empty one makes `journal` the abbreviation, even one push can't write, as one with TeX in it.
- Authors and editors are compared in order, read as BibTeX reads names: `and` between spaces separates names in any case, a `~` within a name is a space (so `Doe~and~Smith` is one name), and an escaped brace, as in `{Research \{EU\} Council}`, is a brace; a name list with an escaped brace outside any group, which BibTeX counts as a group's, is left out.

  A name written as Zotero's export writes the creator, as `Garcia Lopez` for a last name with no first name, is that creator. A role whose names the entry gives, name for name and in order, as Zotero's export writes them is unchanged, even where two of its creators export the same text. When they differ, that role's names are replaced and Zotero's other creators, such as translators, stay where they were.

  Each name the entry gives exactly as Zotero's export writes one of the role's creators, case included, stays as Zotero has it, wherever the entry puts it, so correcting one coauthor rewrites no other, and moving, inserting or deleting an author keeps `Garcia Lopez` one last name.

  Where the entry gives that text more than once, or two of the role's creators export it, as a last name `Reed, Ann` and the person Ann Reed, which creator a name is can't be told, and the entry's own reading is written, except for a name at that creator's own place, which keeps it; a list that only reorders the role's creators keeps them all, the two that export alike in their stored order, but a deletion of one of them can't be assigned and writes the entry's reading.

  When the number of names is the same, each name takes the place of the one it replaces, so a translator between two authors stays between them. When it changes, the role's names are written as one run where the role first appeared, so a translator or editor that was between two authors moves after them, and the report lists the whole creator list before and after.

  Zotero's export lists series editors in `editor` with the editors, so an item with series editors is compared that way, and a different `editor` list, even one that only drops a series editor, is left out and reported rather than guessed at; change those names in Zotero.

A last name stored with literal braces, as `Research {EU} Council` in a two-field name, exports as `Research \{EU\} Council`, which push reports as a name list it can't read rather than guess at; change such a name in Zotero. A name list ending `and others` is read as the start of the list: it agrees with Zotero when its names are Zotero's first ones, and is otherwise left out rather than cutting Zotero's list short.

A name list with a name BibTeX doesn't read as one, such as an empty name, a stray `and`, or a name with more than two commas, is left out. A field given as a `@string` macro's name is left out, and so is a field the entry gives twice, such as two `title` fields, since BibTeX reads the first and biber the last. A PMID is read as the matcher reads it, so `PMID: 12345` is 12345; one that isn't a PubMed id, such as `pending`, is left out.

Push never writes `file`, `keywords`, `note`, `zotero-key`, or `zotero-uri`. Fields Zotero has nowhere to put are listed as "not pushed" in the report, and so is any value that still holds a TeX command after decoding, because Zotero would store the command literally, or TeX math between two dollar signs, as `$x^{12}$`, whose grouping Zotero's text can't keep.

Such a value isn't reported when it is Zotero's own text once formatting is set aside, as `\textit{E. coli}` is Zotero's `<i>E. coli</i>` and `H$_{2}$O` its `H<sub>2</sub>O`; a formula that differs in anything written between the dollar signs, groups, case, spaces and font commands included (only the `\textrm` Zotero's export puts in a sub- or superscript is read away), as a subscript for a superscript, `$x^12$` for `$x^{12}$`, `$\frac{ab}{c}$` for `$\frac{a}{bc}$` or `$p$` for `$P$`, is reported as not pushed.

To protect your library, push changes an existing item only when the entry is tied to it by a stored Zotero identity, its citation key, a DOI, an ISBN, or a PMID. An entry that matches only by URL or by title, author and year is reported and left alone, because a wrong match would overwrite someone else's record, and git can't undo that.

A book and a chapter or paper in it aren't matched to each other by the ISBN they share, and neither are a book and another kind of item, such as an audio recording, with the same ISBN. An entry whose DOI, ISBN, PMID or URL is written with a TeX command, as `\url{…}`, is left alone until it is written plainly; escaped punctuation, as `\_`, is read.

An entry is also left alone when its DOI differs from its matched item's (in the DOI field or a `DOI:` line of Extra), when its DOI belongs to another item, when its PMID belongs to another item or differs from its matched item's, when its ISBN belongs to another book (an ISBN-10 with a correct check digit and its ISBN-13 count as one; an ISBN the matched item has too, as a set's ISBN on each of its volumes, doesn't count against it; and a chapter's ISBN counts against a book it matched), when another item answers to its citation key too (in its Citation Key field; in a `Citation Key:` line of Extra, which Zotero's BibTeX export uses instead of the field; or, for an item with neither, in the key Zotero's export makes from its first author, title and year, as `doe_strata_2020`), when two entries match the same item, or when two entries would give the same DOI, PMID or ISBN to items.

Two new entries with the same identifier are left alone even when their item type has no field for it, since they name one work. An entry left alone for any reason still counts: no other entry can give its DOI, PMID or ISBN to an item, or write the item it names.

An entry whose key is only one item's `Citation Key:` line of Extra is left alone and reported, even when push also finds that item by title, author and year: Zotero's export gives that item the key, but push can't be sure Zotero's export doesn't give it to another item too (see below), so it won't write on it. Check which item the entry is in Zotero and link it with `zotero-key`.

An entry isn't created when its key is the one Zotero's export makes for an item with none stored, since it may be that item: give the item the citation key in Zotero.

Push follows Zotero's way of making that key closely but not exactly, so it also doesn't create an entry when an item with no citation key stored has the entry's title and its names, compared as Zotero's export writes them, author field against authors and editor field against editors and series editors, and no year that differs. A name list push can't read counts as the same names here. Such an entry is reported as possibly that item; this holds back some new works too, as a new paper with an old one's title and authors and a different DOI: create those in Zotero.

For the same reason, an entry matched to an item by its citation key, DOI, PMID or ISBN is left alone, and both items named, when another item with no citation key stored has the entry's title and names, compared the same way, and no year that differs: either may be its item, as when an entry's DOI is edited to that of a chapter with the same title. This also holds back two items with no citation key stored that share a title and names, even where each entry's DOI is its own item's: give them citation keys in Zotero, or link the entries with `zotero-key`. Nor when another item has its DOI or PMID (in its field or in any line of Extra, in either the `DOI: …` form or the older `{:doi:…}` form) or, for a book, its ISBN (in its field or Extra).

An item whose Extra field has a line Zotero would move into an empty field, or a `Type:` line naming another item type, is left alone too: Zotero rewrites such an item whenever it's saved through the local API, even just to add it to a collection, so move those lines in Zotero first. An item is left alone too when Zotero's answer leaves out its collections, or its creators when the entry has authors or editors, since a write replaces each list whole.

If a different Zotero answers while push reads the library, as after switching Zotero profiles, push stops before planning anything. Each item is written under the version Zotero gave it when the push read the library. Each POST of up to 50 items also checks the library version against the version from the initial read, or from the previous batch's response, before Zotero saves the batch.

Before a later batch, push also checks item versions for changes since the preceding batch began, so an edit to any item while Zotero saved that batch, including one the push just wrote, stops it too. That item check can't see a collection renamed or an item deleted for good during the preceding batch, and an edit during the last batch isn't checked, since nothing is written after it. Run the push again to replan.

A push that stops without an answer from Zotero, as on a timeout, can be run again straight away. Push creates each item under an item key made from its citation key, the library and the Zotero instance, the same on every run, so a second run and a first request Zotero is still saving name the same item, and Zotero refuses whichever comes second rather than making a copy. A create Zotero refuses this way is reported as Zotero already having an item under that key: run the push again, and it finds the item.

Push creates an item only under a key no item in the library has, counting the trash, notes and attachments, since Zotero would take a create under some taken keys as an edit of the item there. When the key is taken, the entry is left alone, and the report says what holds the key: an item with another citation key, an item in the trash, or a note or attachment.

Two citation keys can, rarely, make the same item key; such an entry can't be created by push, so create it in Zotero, or give it another citation key. If an item push created loses its citation key in Zotero, and another item is given that citation key, push leaves the entry alone and names both, since it can't tell which one the entry means.

The first push asks for permission: Zotero shows a dialog. Choose **Always Allow** so you aren't asked again. The extension keeps the key in VS Code's secret storage. From the command line, run `manuscript-markdown zotero authorize` once (see [CLI](cli.md#zotero)).

If a Better BibTeX auto-export with "keep updated" writes to the same `.bib` file, turn it off or point it elsewhere. Otherwise every change in Zotero, including the push's own, rewrites the file you edit.

See [UI reference](ui.md#push-bibliography-to-zotero) for the flow and messages.

## YAML Frontmatter

When a DOCX has Zotero document preferences, the converter extracts them as YAML frontmatter:

```yaml
---
csl: apa
locale: en-US
zotero-notes: in-text
---
```

| Field | Description |
|-------|-------------|
| `csl` | CSL style short name (e.g., `apa`, `chicago-author-date`, `bmj`) or path to a `.csl` file (relative or absolute) |
| `locale` | Optional locale override (e.g., `en-US`, `en-GB`). Defaults to the style's own locale. |
| `zotero-notes` | Optional Zotero note type: `in-text` (default), `footnotes`, or `endnotes`. Legacy alias: `note-type`. Legacy numeric values (0, 1, 2) are still accepted. |

You can also add or modify this frontmatter manually. When a nonempty bibliography is loaded, omitting `csl` uses the bundled APA style for citations and the reference list. Set `csl` to choose another style. Export writes APA to Zotero's document preferences, so Zotero can manage the file, and notes that the Markdown had no `csl`. Import then leaves `csl` out again, unless the preferences in Word name another style, as after a change in Zotero's Document Preferences.

APA is the default because it is bundled and works offline, and its author–year citations stay close to the converter's earlier plain-text fallback. This gives documents a formatted reference list without requiring a style selection first. Use the style required by your journal or collaborators by setting `csl`, for example `csl: vancouver` for numbered citations.

## CSL Citation Styles

### Bundled styles

These 23 styles are available without downloading:

`apa`, `bmj`, `chicago-author-date`, `chicago-notes-bibliography`, `chicago-shortened-notes-bibliography`, `modern-language-association`, `ieee`, `nature`, `cell`, `science`, `american-medical-association`, `american-chemical-society`, `american-political-science-association`, `american-sociological-association`, `vancouver`, `nlm`, `nlm-brackets`, `harvard-cite-them-right`, `american-physics-society`, `elsevier-vancouver`, `journal-of-the-royal-statistical-society`, `perspectives-on-sexual-and-reproductive-health`, `pnas`

The Chicago note styles use the Chicago Manual of Style 18th-edition identifiers. Existing documents may continue to use `chicago-fullnote-bibliography` (mapped to `chicago-notes-bibliography`) or `chicago-note-bibliography` (mapped to `chicago-shortened-notes-bibliography`). These legacy identifiers remain accepted but are not shown in selectors or completions. A DOCX roundtrip normalizes them to the corresponding Chicago 18 identifier.

### Space before a citation

Write a space before a citation as usual. A few styles, such as `american-physics-society`, add their own, and export and the preview then show only yours.

For a style that puts the number right after the text, as `health.¹`, write `health.[@smith2020]`. Import adds no space of its own: the Markdown has one before a citation only where the Word file does.

### Style resolution

When the converter needs a CSL style, it checks in order:

1. **Bundled styles** shipped with the extension
2. **Cached styles** previously downloaded (stored in VS Code's global storage)
3. **Download prompt** — you're asked whether to download from the [CSL styles repository](https://github.com/citation-style-language/styles-distribution). Downloaded styles are cached for future use.
4. **Fallback** — if you decline, or the download fails or takes more than 30 seconds, citations are exported as plain text and a warning is shown.

### Using a local CSL file

Set `csl` to a file path instead of a style name. Relative paths are resolved relative to the markdown file's directory:

```yaml
---
csl: custom-journal.csl
---
```

Absolute paths also work:

```yaml
---
csl: /Users/me/styles/custom-journal.csl
---
```

## What Zotero Sees After Export

When you export back to DOCX with a `csl` field in frontmatter, the converter produces a document that Zotero can recognize and manage:

- **Document preferences**: The `csl`, `locale`, and `zotero-notes` values are written to `docProps/custom.xml` as `ZOTERO_PREF_*` properties (Zotero's dataVersion 4 format). This tells the Zotero Word plugin which citation style and settings the document uses.
- **Citation field codes**: Each citation becomes an `ADDIN ZOTERO_ITEM CSL_CITATION` field code containing full CSL-JSON item data, item URIs, and any locators — the same structure Zotero itself writes.
- **Bibliography field**: A `ZOTERO_BIBL` field code is appended at the end of the document with the rendered bibliography.

After opening the exported DOCX in Word, Zotero's plugin can refresh citations, change the citation style, or add new references as usual.

## Troubleshooting

### Zotero Word extension prompts you to choose a citation style

Make sure the Markdown frontmatter includes a `csl` field. Without it, the converter doesn't write Zotero document preferences to the DOCX.

### CSL style not found

If you see a download prompt, the style isn't bundled. You can download it (it will be cached), or check that the style name matches one from the [CSL styles repository](https://github.com/citation-style-language/styles-distribution). Common mistake: using a display name like "APA 7th Edition" instead of the short name `apa`.

### Word shows unsaved changes after opening a citation document

Documents with Zotero citation field codes (or tables) may be marked as modified by Word on open. This is a Word behavior — Word recalculates citation fields and table column widths during open, which sets the unsaved-changes flag. Even re-opening a document that was saved by Word itself shows the same behavior. This affects documents generated by Manuscript Markdown, Zotero, or any other tool that uses Word citation field codes.

### Wrong citation format

Verify the `csl` frontmatter field matches the style you expect. If you're getting author-date output but want numeric, switch to a numeric style (e.g., `vancouver`, `ieee`). If citations appear as plain `(Author Year)` without proper formatting, the CSL style may not have loaded — check for warning messages during export.

## References

- [Zotero Documentation: Word Field Codes](https://www.zotero.org/support/kb/word_field_codes)
- [Pandoc Citation Syntax](https://pandoc.org/chunkedhtml-demo/8.20-citation-syntax.html)
- [CSL Styles Repository](https://github.com/citation-style-language/styles-distribution)
- [Zotero Forums: Field Code Structure](https://forums.zotero.org/discussion/89432/why-field-code-in-ms-word-contain-so-much-informations)
- [Office Open XML: Field Codes](https://officeopenxml.com/WPfields.php)
