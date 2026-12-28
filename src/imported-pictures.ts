// Where import puts a Word document's pictures. The document names each
// picture's file, and is untrusted, so its name alone decides nothing: the
// Markdown, whose files the preview shows and export copies into a .docx
// that may go back to its sender, names a file only where that file holds
// the picture already, or import writes it there, or the author's own text
// names it (see KeepsPicture).
import { createHash } from 'crypto';
import { existsSync, statSync } from 'fs';
import { basename, dirname, isAbsolute, posix, relative, resolve } from 'path';
import { hasEdgeSpace, hasImageSignature, isSupportedImageFormat } from './image-utils';
import { isForeignNetworkPath } from './network-path';
import type { ProjectFiles } from './project-files';
import { readRegularFileSync } from './regular-file';

type NotKept = 'missing' | 'differs' | 'outside';

export interface PlacedPicture {
  /** The path the Markdown gives, from the paper's folder */
  path: string;
  /** Whether import has to write the picture there */
  save?: true;
  /** Why the path isn't the one the document gives, where it gave one */
  instead?: { name: string; there: NotKept };
}

/** The file for the picture `data`, which is `media` in the package and
 *  which the document names `name`. Each picture is written once at most,
 *  however many names it has. */
export type PlacePicture = (name: string, media: string, data: Uint8Array) => PlacedPicture;

/** Which picture is at a path, for import to tell whether the .docx still has
 *  the one export put there. Word's file lists these. */
export function pictureId(path: string, data: Uint8Array): string {
  return createHash('sha1').update(posix.normalize(path.replace(/\\/g, '/')) + '\0').update(data).digest('hex').slice(0, 16);
}

/** Whether the Markdown names `path` as the document does, and nothing is
 *  written, though `data`, the picture the document gives that name, isn't
 *  the file's there, or there's no file, if not `isThere` */
export type KeepsPicture = (path: string, data: Uint8Array, isThere: boolean) => boolean;

/** Whether nothing is at a path in the output folder (true), something is
 *  (false), or it's no place to write ('blocked'), as past a link */
export type PathFree = (relative: string) => boolean | 'blocked';

/** What a path can't hold, as export would read it otherwise: a scheme's or
 *  a drive's colon, an escape or a character reference, as %2E%2E/x.png for
 *  ../x.png, a fragment or a query */
const UNSAFE = /[\p{Cc}:%&#?]/u;

/** Whether the Markdown can give `path` so that export reads that path.
 *  Markdown drops the spaces a path starts or ends with, so in one that has
 *  any, as ` ./../x.png`, the ./ or .. after them would lead elsewhere. So
 *  with those around any /, as a section's file gives the path from its own
 *  folder, where `a/ /etc/x.png` is ` /etc/x.png`. */
const readsBack = (path: string) => !UNSAFE.test(path) && !hasEdgeSpace(path);

// In capitals, as macOS takes s and \u017F, and \u03C3 and \u03C2, as one letter
const key = (path: string) => path.normalize().toLowerCase().toUpperCase().normalize();
const extensionOf = (path: string) => /\.([a-z]+)$/i.exec(path)?.[1].toLowerCase().replace('jpeg', 'jpg') ?? '';

/** The images export couldn't embed: their paths, and any hidden Markdown in
 *  their place that is more than one image, as export never writes */
export interface UnembeddedImages { paths: Set<string>; others: string[] }

export interface ImportedPictures {
  place: PlacePicture;
  /** What import says of the pictures it placed */
  warnings(pictures: PlacedPicture[]): string[];
  /** And of the images export couldn't embed, whose paths come back as written */
  unembedded(images: UnembeddedImages): string[];
}

/** The pictures of one import, whose Markdown is `parent`. */
export function importedPictures(parent: string, free: PathFree, project: ProjectFiles, keeps?: KeepsPicture): ImportedPictures {
  // Word gives paths from the paper's folder, even for a section. Before
  // checking whether a file is there, ask whether the paper may show it.
  const inProject = (file: string) => !isForeignNetworkPath(file, parent) && project.has(file, parent);
  return {
    place: placePictures(parent, free, inProject, keeps),
    warnings: pictureWarnings,
    unembedded: images => unembeddedWarnings(dirname(parent), images, inProject),
  };
}

function placePictures(parent: string, free: PathFree, inProject: (file: string) => boolean, keeps?: KeepsPicture): PlacePicture {
  const root = dirname(parent);
  const folder = basename(parent).replace(/\.md$/i, '');
  const planned = new Map<string, string>(); // the media at each path import writes
  const saved = new Map<string, string>(); // the path of each media import writes
  const reached = new Map<string, number>();

  // What is at each path, once for each picture, as a document can write
  // one path in thousands of ways
  const found = new Map<string, 'same' | NotKept>();
  const there = (path: string, media: string, data: Uint8Array) => {
    const file = resolve(root, path);
    const known = media + '\0' + file;
    let state = found.get(known);
    if (!state) found.set(known, state = compare(file, data));
    return state;
  };
  // Its size first, so no file but one that may be the picture is read
  const compare = (file: string, data: Uint8Array) => {
    if (!inProject(file)) return 'outside';
    try {
      const stat = statSync(file);
      if (!stat.isFile() || stat.size !== data.length) return 'differs';
      return readRegularFileSync(file, data.length).equals(data) ? 'same' : 'differs';
    } catch (error) {
      return error instanceof Error && 'code' in error && ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes(String(error.code)) ? 'missing' : 'differs';
    }
  };
  const save = (path: string, media: string): string => {
    planned.set(key(path), media);
    saved.set(media, path);
    return path;
  };

  return (name, media, data) => {
    const mediaName = posix.basename(media);
    const extension = extensionOf(mediaName);
    const written = name.replace(/\\/g, '/');
    // A name Word gave, as Picture 1, or one of the extension alone, is no path
    const named = isSupportedImageFormat(extensionOf(written)) && !/(?:^|\/)\.[a-z]+$/i.test(written);
    let instead: PlacedPicture['instead'];
    if (named && readsBack(written) && !written.startsWith('//')) {
      const path = posix.normalize(written);
      const holder = planned.get(key(path));
      // As import writes it, as it may differ in case
      if (holder === media) return { path: saved.get(media)! };
      const state = holder === undefined ? there(path, media, data) : 'differs';
      if (state === 'same' && hasImageSignature(data)) return { path: written };
      if (holder === undefined && (state === 'differs' || state === 'missing') && keeps?.(path, data, state === 'differs')) return { path: written };
      // Where it was, in the paper's folder. Not in a folder named as a
      // file is, which import may be about to write.
      if (state === 'missing' && !saved.has(media) && !isAbsolute(path) && !path.startsWith('../') && extensionOf(path) === extension
          && !/\.(?:md|markdown|bib|png|jpe?g|gif|svg)\//i.test(path) && free(path) === true) {
        return { path: save(path, media), save: true };
      }
      instead = { name: written, there: state === 'same' ? 'differs' : state };
    }
    const already = saved.get(media);
    if (already !== undefined) return { path: already, instead };

    // By its own name, in a folder named after the Markdown file, or beside
    // it where there can be no such folder. Never over another file.
    const own = posix.basename(written).replace(/\.[^.]*$/, '');
    const stems = [...named ? [own] : [], mediaName.replace(/\.[^.]*$/, ''), 'image'].filter(stem => stem && readsBack(stem));
    for (const dir of readsBack(folder) ? [folder + '/', ''] : ['']) {
      for (const stem of stems) {
        const first = dir + stem + '.' + extension;
        for (let n = reached.get(key(first)) ?? 1; ; n++) {
          const path = n === 1 ? first : dir + stem + '-' + n + '.' + extension;
          const holder = planned.get(key(path));
          const state = holder !== undefined ? false : free(path);
          if (state === 'blocked') break;
          if (state || holder === undefined && there(path, media, data) === 'same') {
            reached.set(key(first), n + 1);
            save(path, media);
            return state ? { path, save: true, instead } : { path, instead };
          }
        }
      }
    }
    // The parent's own folder always has a free image-2.png
    throw new Error('Cannot save a picture beside ' + parent);
  };
}

const MOST_LISTED = 10;

const shortened = (path: string) => path.length > 100 ? path.slice(0, 50) + '\u2026' + path.slice(-49) : path;
const listed = (all: string[]) => all.slice(0, MOST_LISTED).map(shortened).join(', ') + (all.length > MOST_LISTED ? ' and ' + (all.length - MOST_LISTED) + ' more' : '');

function unembeddedWarnings(root: string, { paths, others }: UnembeddedImages, inProject: (file: string) => boolean): string[] {
  const missing: string[] = [], outside: string[] = [], refused: string[] = [];
  for (const path of paths) {
    if (/^(?:[a-z][a-z0-9+.-]+:|[\\/]{2})/i.test(path)) continue; // a URL
    const file = resolve(root, path);
    if (!inProject(file)) refused.push(path);
    else if (!existsSync(file)) missing.push(path);
    else if (/^\.\.(?:[\\/]|$)/.test(relative(root, file)) || isAbsolute(relative(root, file))) outside.push(path);
  }
  return [
    ...missing.length ? ['The Word document has no picture for these images, and no file is there: ' + listed(missing) + '.'] : [],
    ...refused.length ? ['The Word document has no picture for ' + listed(refused) + '. Import skips paths outside the project.'] : [],
    ...outside.length ? ['The Word document has no picture for these images, which are files outside the paper\'s folder that the next export would copy into Word. Check that you want them there: ' + listed(outside) + '.'] : [],
    ...others.length ? ['The Word document hides Markdown that isn\'t an image alone, which the next export would read. Check it: ' + listed(others) + '.'] : [],
  ];
}

function pictureWarnings(pictures: PlacedPicture[]): string[] {
  const moved = pictures.flatMap(({ path, instead }) => {
    if (!instead) return [];
    const name = shortened(instead.name);
    if (instead.there === 'outside') return ['The picture\'s path ' + name + ' is outside the project, so the Markdown names the copy in ' + path + '.'];
    if (instead.there === 'missing') return ['There is no picture at ' + name + ', so the one in the Word document is in ' + path + ', which the Markdown names instead.'];
    return ['The picture at ' + name + ' isn\'t the one in the Word document, which is in ' + path + '. The Markdown names ' + path + '; change it back to keep yours.'];
  });
  const others = pictures.filter(({ save, instead }) => save && !instead).map(({ path }) => path);
  const warnings = moved.length <= MOST_LISTED ? moved
    : [...moved.slice(0, MOST_LISTED), (moved.length - MOST_LISTED) + ' more pictures are in other files than the Word document names.'];
  if (others.length) warnings.push('Saved ' + (others.length === 1 ? 'a picture' : others.length + ' pictures') + ' from the Word document: ' + listed(others) + '.');
  return warnings;
}
