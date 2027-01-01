import { describe, it, expect } from 'bun:test';
import * as fc from 'fast-check';
import * as fs from 'fs';
import * as path from 'path';
import { FRONTMATTER_MENU_SETTINGS, frontmatterSettingCommand } from './frontmatter-settings';

describe('Toolbar Configuration Property-Based Tests', () => {
  
  // Helper to load package.json
  const loadPackageJson = () => {
    const packageJsonPath = path.join(__dirname, '..', 'package.json');
    return JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
  };

  const markdownWhen = 'editorLangId =~ /^(markdown|python-markdown)$/';
  const toolbarWhen = markdownWhen + ' && !isInDiffEditor';

  // The Bibliography menu's commands find the .bib file from the editor's
  // file (vscode-remote in the workbench of a remote window), so an
  // untitled editor, or a local file in a remote window, doesn't get the menu
  const bibliographyWhen = markdownWhen + ' && ((resourceScheme == file && !remoteName) || resourceScheme == vscode-remote) && !isInDiffEditor';

  // Helper to get Manuscript Markdown-related toolbar entries
  const getManuscriptMarkdownToolbarEntries = (packageJson: any) => {
    const editorTitleMenu = packageJson.contributes?.menus?.['editor/title'] || [];
    
    return editorTitleMenu.filter((entry: any) => {
      // Only include entries with the markdown-editor when clause
      if (entry.when !== toolbarWhen && entry.when !== bibliographyWhen) {
        return false;
      }
      // Check if it's a Manuscript Markdown command
      if (entry.command && entry.command.startsWith('manuscript-markdown.')) {
        return true;
      }
      // Check if it's one of the Markdown toolbar submenus
      if (entry.submenu && (
        entry.submenu === 'markdown.annotations' ||
        entry.submenu === 'markdown.formatting' ||
        entry.submenu === 'markdown.bibliography' ||
        entry.submenu === 'markdown.exportDocx'
      )) {
        return true;
      }
      return false;
    });
  };

  /**
   * Feature: editor-toolbar-buttons, Property 1: Toolbar button visibility configuration
   * Validates: Requirements 1.1, 1.3, 1.4, 2.1, 2.3, 2.4
   * 
   * For any toolbar button entry in the editor/title menu, the when clause should be
   * restricted to supported Markdown editors outside diff editor mode.
   */
  describe('Property 1: Toolbar button visibility configuration', () => {
    it('should validate when clause for all Manuscript Markdown toolbar entries', () => {
      fc.assert(
        fc.property(
          fc.constant(loadPackageJson()),
          (packageJson) => {
            const toolbarEntries = getManuscriptMarkdownToolbarEntries(packageJson);
            
            // Verify we found the expected entries
            expect(toolbarEntries.length).toBeGreaterThan(0);
            
            // Check each entry has the correct when clause
            for (const entry of toolbarEntries) {
              expect(entry.when).toBeDefined();
              expect(entry.when).toBe(entry.submenu === 'markdown.bibliography'
                ? bibliographyWhen
                : toolbarWhen);
            }
            
            return true;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should verify all expected toolbar entries exist with correct when clauses', () => {
      const packageJson = loadPackageJson();
      const toolbarEntries = getManuscriptMarkdownToolbarEntries(packageJson);
      
      // Should have exactly 4 entries: formatting, annotations, bibliography, and Word export
      expect(toolbarEntries.length).toBe(4);
      
      // Find each expected entry
      const formattingSubmenu = toolbarEntries.find((e: any) => e.submenu === 'markdown.formatting');
      const annotationsSubmenu = toolbarEntries.find((e: any) => e.submenu === 'markdown.annotations');
      const exportSubmenu = toolbarEntries.find((e: any) => e.submenu === 'markdown.exportDocx');
      
      expect(formattingSubmenu).toBeDefined();
      expect(annotationsSubmenu).toBeDefined();
      expect(exportSubmenu).toBeDefined();
      
      // Verify when clauses
      const expectedWhen = toolbarWhen;
      expect(formattingSubmenu.when).toBe(expectedWhen);
      expect(annotationsSubmenu.when).toBe(expectedWhen);
    });
  });

  /**
   * Feature: editor-toolbar-buttons, Property 2: Button grouping and ordering
   * Validates: Requirements 3.1, 3.2
   * 
   * The four Manuscript Markdown toolbar buttons should occupy a contiguous, high-order
   * block in the navigation group so built-in Markdown actions do not interleave with them.
   */
  describe('Property 2: Button grouping and ordering', () => {
    it('should validate navigation group and ordering for all Manuscript Markdown toolbar entries', () => {
      fc.assert(
        fc.property(
          fc.constant(loadPackageJson()),
          (packageJson) => {
            const toolbarEntries = getManuscriptMarkdownToolbarEntries(packageJson);
            
            // Verify all entries are in navigation group
            for (const entry of toolbarEntries) {
              expect(entry.group).toBeDefined();
              expect(entry.group).toMatch(/^navigation@\d+$/);
            }
            
            // Verify specific contiguous ordering
            const formattingSubmenu = toolbarEntries.find((e: any) => e.submenu === 'markdown.formatting');
            const annotationsSubmenu = toolbarEntries.find((e: any) => e.submenu === 'markdown.annotations');
            const exportSubmenu = toolbarEntries.find((e: any) => e.submenu === 'markdown.exportDocx');
            
            expect(formattingSubmenu?.group).toBe('navigation@100');
            expect(annotationsSubmenu?.group).toBe('navigation@101');
            expect(toolbarEntries.find((e: any) => e.submenu === 'markdown.bibliography')?.group).toBe('navigation@102');
            expect(exportSubmenu?.group).toBe('navigation@103');
            
            return true;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should verify buttons appear in correct order in the array', () => {
      const packageJson = loadPackageJson();
      const editorTitleMenu = packageJson.contributes?.menus?.['editor/title'] || [];
      
      // Find indices of our three entries
      const formattingIndex = editorTitleMenu.findIndex((e: any) => e.submenu === 'markdown.formatting');
      const annotationsIndex = editorTitleMenu.findIndex((e: any) => e.submenu === 'markdown.annotations');
      const bibliographyIndex = editorTitleMenu.findIndex((e: any) =>
        e.submenu === 'markdown.bibliography' && e.when === bibliographyWhen);
      const exportIndex = editorTitleMenu.findIndex((e: any) => e.submenu === 'markdown.exportDocx');
      
      // All should be found
      expect(formattingIndex).toBeGreaterThanOrEqual(0);
      expect(annotationsIndex).toBeGreaterThanOrEqual(0);
      expect(exportIndex).toBeGreaterThanOrEqual(0);
      
      // Verify they appear in order (array order should match logical order)
      expect(formattingIndex).toBeLessThan(annotationsIndex);
      expect(annotationsIndex).toBeLessThan(bibliographyIndex);
      expect(bibliographyIndex).toBeLessThan(exportIndex);
    });

    it('should verify all buttons are in the same navigation group', () => {
      fc.assert(
        fc.property(
          fc.constant(loadPackageJson()),
          (packageJson) => {
            const toolbarEntries = getManuscriptMarkdownToolbarEntries(packageJson);
            
            // Extract group names (without @suffix)
            const groups = toolbarEntries.map((e: any) => {
              const match = e.group?.match(/^([^@]+)/);
              return match ? match[1] : null;
            });
            
            // All should be in 'navigation' group
            for (const group of groups) {
              expect(group).toBe('navigation');
            }
            
            return true;
          }
        ),
        { numRuns: 100 }
      );
    });
  });

  describe('DOCX actions in remote workspaces', () => {
    it('hides Open in Word from DOCX menus when a remote host is active', () => {
      const packageJson = loadPackageJson();
      const expectedWhen = 'resourceExtname == .docx && !remoteName';
      const menuIds = ['docx.actions', 'explorer/context'];

      for (const menuId of menuIds) {
        const entries = packageJson.contributes?.menus?.[menuId] || [];
        const openInWord = entries.find(
          (entry: any) => entry.command === 'manuscript-markdown.openInWord'
        );

        expect(openInWord).toBeDefined();
        expect(openInWord.when).toBe(expectedWhen);
      }
    });
  });

  describe('Export to Word menu', () => {
    const previewWhen = "activeWebviewPanelId == 'markdown.preview' || activeCustomEditorId == 'vscode.markdown.preview.editor'";

    it('contributes each submenu at most once to a menu, as VS Code requires', () => {
      // VS Code drops a second entry for a submenu already in a menu, with a
      // warning, whatever their when clauses.
      const menus = loadPackageJson().contributes?.menus || {};
      for (const [menuId, entries] of Object.entries(menus) as [string, any[]][]) {
        const submenus = entries.map(e => e.submenu).filter(Boolean);
        expect({ menuId, submenus }).toEqual({ menuId, submenus: [...new Set(submenus)] });
      }
    });

    it('opens from the Markdown preview title bar, offering only the export commands', () => {
      const packageJson = loadPackageJson();
      const editorTitleMenu = packageJson.contributes?.menus?.['editor/title'] || [];
      const previewEntries = editorTitleMenu.filter((e: any) => e.when === previewWhen);
      expect(previewEntries.map((e: any) => e.submenu ?? e.command)).toEqual(['markdown.preview.exportDocx', 'markdown.preview.bibliography']);

      const submenus = packageJson.contributes?.submenus || [];
      const previewMenu = submenus.find((e: any) => e.id === 'markdown.preview.exportDocx');
      const editorMenu = submenus.find((e: any) => e.id === 'markdown.exportDocx');
      expect({ label: previewMenu?.label, icon: previewMenu?.icon })
        .toEqual({ label: editorMenu?.label, icon: editorMenu?.icon });

      // The settings submenus edit the active text editor, which a focused
      // preview doesn't have, so they're only in the editor's menu.
      const items = packageJson.contributes?.menus?.['markdown.preview.exportDocx'] || [];
      expect(items.map((e: any) => e.command ?? e.submenu)).toEqual([
        'manuscript-markdown.exportToWord',
        'manuscript-markdown.exportToPdf',
        'manuscript-markdown.exportToHtml',
        'markdown.exportMore',
      ]);
    });

    it('keeps the less common exports in one submenu of each menu that exports', () => {
      const { menus, commands } = loadPackageJson().contributes;
      for (const menuId of ['markdown.exportDocx', 'markdown.preview.exportDocx', 'explorer/context']) {
        const exports = menus[menuId].map((e: any) => e.command ?? e.submenu).filter((id: string) => /export(?:To|More)/.test(id));
        expect({ menuId, exports }).toEqual({ menuId, exports: ['manuscript-markdown.exportToWord', 'manuscript-markdown.exportToPdf', 'manuscript-markdown.exportToHtml', 'markdown.exportMore'] });
      }
      const titles = menus['markdown.exportMore'].map((e: any) => commands.find((c: any) => c.command === e.command)?.title);
      expect(titles).toEqual(['Export to Word with Template', 'Export to PDF with Template', 'Export to PDF with Changes Accepted', 'Export to HTML with Changes Accepted']);
    });

    it('offers in the Markdown editor and preview title bars what the .bib file\'s Bibliography menu offers', () => {
      const packageJson = loadPackageJson();
      const submenus = packageJson.contributes?.submenus || [];
      const items = (id: string) => (packageJson.contributes?.menus?.[id] || [])
        .map((e: any) => ({ command: e.command, group: e.group }));
      // Two ids, since VS Code takes a submenu once per menu (see above)
      for (const id of ['markdown.bibliography', 'markdown.preview.bibliography']) {
        expect(submenus.find((e: any) => e.id === id)?.label)
          .toBe(submenus.find((e: any) => e.id === 'bibtex.actions')?.label);
        expect(submenus.find((e: any) => e.id === id)?.icon).toBe('$(book)');
        expect(items(id)).toEqual(items('bibtex.actions'));

        // Zotero only where the commands can reach it: not in a remote or web window
        for (const entry of packageJson.contributes?.menus?.[id] || []) {
          expect(entry.when).toBe(entry.command.includes('Zotero') ? '!remoteName && !isWeb' : undefined);
        }
      }
    });

    it('groups every YAML frontmatter setting into submenus', () => {
      const packageJson = loadPackageJson();
      const commands = packageJson.contributes?.commands || [];
      const exportMenu = packageJson.contributes?.menus?.['markdown.exportDocx'] || [];
      const menuIds: Record<string, string> = {
        document: 'markdown.frontmatter.document',
        typography: 'markdown.frontmatter.typography',
        tables: 'markdown.frontmatter.tables',
        citations: 'markdown.frontmatter.citations',
        code: 'markdown.frontmatter.code',
      };

      expect(
        exportMenu.filter((entry: any) => entry.submenu?.startsWith('markdown.frontmatter.'))
          .map((entry: any) => entry.submenu)
      ).toEqual(Object.values(menuIds));

      for (const setting of FRONTMATTER_MENU_SETTINGS) {
        const commandId = frontmatterSettingCommand(setting.key);
        const command = commands.find((entry: any) => entry.command === commandId);
        const submenu = packageJson.contributes?.menus?.[menuIds[setting.group]] || [];
        const menuEntry = submenu.find((entry: any) => entry.command === commandId);

        expect(command?.title).toBe(setting.label);
        expect(menuEntry?.when).toBe(markdownWhen);
      }

      // The submenus may also carry non-setting commands (Sync Bibliography
      // from Zotero sits in the citations submenu), so count only settings.
      const allSettingEntries = Object.values(menuIds)
        .flatMap(menuId => packageJson.contributes?.menus?.[menuId] || [])
        .filter((entry: any) => entry.command?.startsWith('manuscript-markdown.setFrontmatter.'));
      expect(allSettingEntries.length).toBe(FRONTMATTER_MENU_SETTINGS.length);

      expect(
        commands.some((entry: any) => entry.command === 'manuscript-markdown.setCitationStyle')
      ).toBe(true);
      expect(
        exportMenu.some((entry: any) => entry.command === 'manuscript-markdown.setCitationStyle')
      ).toBe(false);
    });
  });
});
