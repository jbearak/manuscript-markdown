import { describe, test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, realpathSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  bibliographyCandidatePaths,
  resolveExistingBibliographyPath,
  defaultBibliographyWritePath,
  resolveBibliographyWritePath,
  resolveBibliographyWritePathForOutput,
  resolveDocumentBibliography,
  resolveDocumentBibliographyPath,
  isPathInsideAny,
  canonicalPath,
  bibliographyTextToMerge,
  mayMergeExistingBibliography,
} from './bibliography-paths';

describe('bibliography path helpers', () => {
  test('relative bibliography prefers markdown directory then workspace root', () => {
    const candidates = bibliographyCandidatePaths('refs/library', '/repo/docs/paper', '/repo');
    expect(candidates).toEqual([
      '/repo/docs/paper/refs/library.bib',
      '/repo/refs/library.bib',
    ]);
  });

  test('absolute bibliography path is not prefixed with workspace root', () => {
    const candidates = bibliographyCandidatePaths('/shared/library', '/repo/docs/paper', '/repo');
    expect(candidates).toEqual(['/shared/library.bib']);
  });

  test('a bibliography on another machine is not looked up on Windows, but one on the document\'s share is', async () => {
    // On Windows a check of \\host\share\... connects to that host
    const checked: string[] = [];
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const exists = async (p: string) => { checked.push(p); return false; };
      await resolveDocumentBibliography('//evil/s/refs', '//team/docs/paper', exists);
      await resolveDocumentBibliography('//team/docs/refs', '//team/docs/paper', exists);
      expect(checked).toEqual(['//team/docs/paper.bib', '//team/docs/refs.bib', '//team/docs/paper.bib']);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  test('resolveExistingBibliographyPath finds workspace-root fallback', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mm-bib-paths-'));
    try {
      const mdDir = join(root, 'docs');
      const wsRoot = join(root, 'workspace');
      mkdirSync(mdDir, { recursive: true });
      mkdirSync(join(wsRoot, 'refs'), { recursive: true });
      const bibPath = join(wsRoot, 'refs', 'library.bib');
      writeFileSync(bibPath, '@article{key,}\n');

      const resolved = await resolveExistingBibliographyPath(
        'refs/library',
        mdDir,
        async (p) => Bun.file(p).exists(),
        wsRoot,
      );
      expect(resolved).toBe(bibPath);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('defaultBibliographyWritePath creates relative paths under markdown directory', () => {
    expect(defaultBibliographyWritePath('refs/library', '/repo/docs/paper'))
      .toBe('/repo/docs/paper/refs/library.bib');
  });

  test('resolveBibliographyWritePath prefers the resolved existing file', () => {
    expect(resolveBibliographyWritePath(
      'refs/library',
      '/repo/docs/paper',
      '/repo/refs/library.bib',
    )).toBe('/repo/refs/library.bib');
  });

  test('resolveBibliographyWritePathForOutput uses the current markdown directory after rename', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mm-bib-write-'));
    try {
      const originalMdDir = join(root, 'original');
      const renamedMdDir = join(root, 'renamed');
      mkdirSync(join(originalMdDir, 'refs'), { recursive: true });
      mkdirSync(renamedMdDir, { recursive: true });
      writeFileSync(join(originalMdDir, 'refs', 'library.bib'), '@article{old,}\n');

      const resolved = await resolveBibliographyWritePathForOutput(
        'refs/library',
        renamedMdDir,
        async (p) => Bun.file(p).exists(),
      );
      expect(resolved).toBe(join(renamedMdDir, 'refs', 'library.bib'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('resolveDocumentBibliographyPath prefers the frontmatter bibliography', async () => {
    const existing = new Set(['/repo/docs/refs.bib', '/repo/docs/paper.bib']);
    const resolved = await resolveDocumentBibliographyPath(
      'refs',
      '/repo/docs/paper',
      async (p) => existing.has(p),
      '/repo',
    );
    expect(resolved).toBe('/repo/docs/refs.bib');
  });

  test('resolveDocumentBibliographyPath falls back to <basePath>.bib', async () => {
    const existing = new Set(['/repo/docs/paper.bib']);
    // Configured but missing, and not configured at all, both fall back.
    for (const bibliography of ['refs', undefined]) {
      const resolved = await resolveDocumentBibliographyPath(
        bibliography,
        '/repo/docs/paper',
        async (p) => existing.has(p),
        '/repo',
      );
      expect(resolved).toBe('/repo/docs/paper.bib');
    }
  });

  test('resolveDocumentBibliographyPath returns undefined when nothing exists', async () => {
    const resolved = await resolveDocumentBibliographyPath(
      'refs',
      '/repo/docs/paper',
      async () => false,
      '/repo',
    );
    expect(resolved).toBeUndefined();
  });

  test('resolveDocumentBibliography reports whether the hit was configured or fallback', async () => {
    // Export warns when a *configured* bibliography is missing but the
    // fallback exists; that warning hangs on this distinction.
    const existing = new Set(['/repo/docs/refs.bib', '/repo/docs/paper.bib']);
    const fileExists = async (p: string) => existing.has(p);

    const configured = await resolveDocumentBibliography('refs', '/repo/docs/paper', fileExists, '/repo');
    expect(configured).toEqual({ path: '/repo/docs/refs.bib', source: 'configured' });

    const missingConfigured = await resolveDocumentBibliography('other', '/repo/docs/paper', fileExists, '/repo');
    expect(missingConfigured).toEqual({ path: '/repo/docs/paper.bib', source: 'fallback' });

    const unconfigured = await resolveDocumentBibliography(undefined, '/repo/docs/paper', fileExists, '/repo');
    expect(unconfigured).toEqual({ path: '/repo/docs/paper.bib', source: 'fallback' });
  });
});

describe('isPathInsideAny', () => {
  test('a path in or under a folder is inside it', () => {
    expect(isPathInsideAny('/repo/docs/refs.bib', ['/repo/docs'])).toBe(true);
    expect(isPathInsideAny('/repo/docs/sub/refs.bib', ['/other', '/repo'])).toBe(true);
    expect(isPathInsideAny('/repo/docs/..cache/refs.bib', ['/repo/docs'])).toBe(true);
  });
  test('a path above, beside or elsewhere is not', () => {
    expect(isPathInsideAny('/repo/refs.bib', ['/repo/docs'])).toBe(false);
    expect(isPathInsideAny('/repo/docs/../../home/u/thesis.bib', ['/repo/docs'])).toBe(false);
    expect(isPathInsideAny('/repo/docs-other/refs.bib', ['/repo/docs'])).toBe(false);
    expect(isPathInsideAny('/Users/u/refs.bib', [])).toBe(false);
  });
});

describe('canonicalPath', () => {
  test('a new file under a symlinked folder resolves to where it would be written', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'canon-')));
    try {
      mkdirSync(join(root, 'ws'));
      mkdirSync(join(root, 'outside'));
      symlinkSync(join(root, 'outside'), join(root, 'ws', 'link'));
      const target = await canonicalPath(join(root, 'ws', 'link', 'new', 'thesis.bib'));
      expect(target).toBe(join(root, 'outside', 'new', 'thesis.bib'));
      expect(isPathInsideAny(target!, [(await canonicalPath(join(root, 'ws')))!])).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a path through a dangling symlink has no known destination', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'canon-')));
    try {
      mkdirSync(join(root, 'ws'));
      symlinkSync(join(root, 'outside', 'thesis.bib'), join(root, 'ws', 'refs.bib'));
      expect(await canonicalPath(join(root, 'ws', 'refs.bib'))).toBeUndefined();
      symlinkSync(join(root, 'nowhere'), join(root, 'ws', 'gone'));
      expect(await canonicalPath(join(root, 'ws', 'gone', 'x.bib'))).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('bibliographyTextToMerge', () => {
  const text = '% Bibliothèque\n@book{a, author = {Müller, J.}}\n';
  test.each([
    ['Latin-1', Buffer.from(text, 'latin1')],
    ['UTF-16 with its mark', Buffer.from('\uFEFF' + text, 'utf16le')],
    ['UTF-16 of ASCII, with no mark', Buffer.from('@book{a, title = {A}}', 'utf16le')],
  ])('refuses a file in %s, by name', (_name, bytes) => {
    expect(() => bibliographyTextToMerge(bytes, '/p/refs.bib')).toThrow(/^\/p\/refs\.bib is not UTF-8.*Save it as UTF-8/);
  });
  test('reads UTF-8, with its byte order mark', () => {
    for (const read of [text, '\uFEFF' + text, '\uFFFD']) expect(bibliographyTextToMerge(Buffer.from(read), 'x')).toBe(read);
  });
});

describe('mayMergeExistingBibliography', () => {
  test.skipIf(process.platform === 'win32')('merges a bibliography read outside the folder only into that same file', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'merge-folder-'));
    const outside = mkdtempSync(join(tmpdir(), 'merge-outside-'));
    try {
      const secret = join(outside, 'secret.txt');
      writeFileSync(secret, 'x');
      const link = join(folder, 'paper.bib');
      symlinkSync(secret, link);
      const inside = join(folder, 'refs.bib');
      writeFileSync(inside, 'x');
      // Written through the link, over the file it was read from
      expect(await mayMergeExistingBibliography(link, link, false, [folder])).toBe(true);
      // A regular file in place of the link, or another file
      expect(await mayMergeExistingBibliography(link, link, true, [folder])).toBe(false);
      expect(await mayMergeExistingBibliography(link, join(folder, 'other.bib'), false, [folder])).toBe(false);
      expect(await mayMergeExistingBibliography(secret, inside, false, [folder])).toBe(false);
      // One inside the folder, wherever it's written
      expect(await mayMergeExistingBibliography(inside, join(folder, 'other.bib'), false, [folder])).toBe(true);
      expect(await mayMergeExistingBibliography(inside, inside, true, [folder])).toBe(true);
    } finally {
      rmSync(folder, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
