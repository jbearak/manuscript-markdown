import { criticSpanAt } from './inline-syntax';
import type { RevisionMetadata } from './revision-metadata';
import { resolvedMarkerAt, restoreCriticLineBreaks } from './critic-markup';
import { isEscapedAt } from './math-delimiters';

export type CriticMathPart = (
  | { type: 'math'; content: string }
  | { type: 'addition' | 'deletion' | 'highlight' | 'comment'; content: string }
  | { type: 'substitution'; oldContent: string; newContent: string }) & { metadata?: RevisionMetadata };

const CRITIC_MATH_OPENER_RE = /\{(?:\+\+|--|==|~~|>>)/;

/**
 * Split an inline equation containing CriticMarkup into renderable math and
 * annotation parts. Returns undefined when the equation has no complete
 * CriticMarkup span, so the normal math parser can handle it unchanged.
 *
 * Each annotated payload is intentionally treated as a self-contained LaTeX
 * fragment. That lets the preview and DOCX exporter put semantic CriticMarkup
 * wrappers around only the changed portion of an equation.
 */
export function splitCriticMarkupInMath(src: string, cuts?: number[]): CriticMathPart[] | undefined {
  if (!CRITIC_MATH_OPENER_RE.test(src)) return undefined;
  src = restoreCriticLineBreaks(src);
  // Each opener's closer, and a substitution's ~>, from one search of the
  // equation for each, as each unclosed opener searched the rest of it
  const state = { src, posMax: src.length };
  const parts: CriticMathPart[] = [];
  let textStart = 0;
  let pos = 0;
  let found = false;

  const pushMathBefore = (index: number) => {
    if (index > textStart) parts.push({ type: 'math', content: src.slice(textStart, index) });
  };

  while (pos < src.length - 2) {
    // A {x} is LaTeX's, as in e^{x}{>>note<<}
    if (src.charAt(pos) !== '{' || isEscapedAt(src, pos) || resolvedMarkerAt(src, pos)) {
      pos++;
      continue;
    }

    const span = criticSpanAt(state, pos);
    if (!span || span.kind === 'range_start' || span.kind === 'range_end' || (span.kind === 'comment' && span.id !== undefined)) {
      pos++;
      continue;
    }
    // Each fragment ends a LaTeX comment, even when import has to put
    // them all on one line. Give it the same boundaries.
    cuts?.push(span.contentStart);
    if (span.kind === 'substitution') cuts?.push(span.separator);
    cuts?.push(span.contentEnd);
    pushMathBefore(pos);
    const credit = 'metadata' in span && span.metadata ? { metadata: span.metadata } : {};
    if (span.kind === 'substitution') {
      parts.push({ type: span.kind, oldContent: src.slice(span.contentStart, span.separator),
        newContent: src.slice(span.separator + 2, span.contentEnd), ...credit });
    } else {
      parts.push({ type: span.kind, content: src.slice(span.contentStart, span.contentEnd), ...credit });
    }
    pos = textStart = span.end;
    found = true;
  }

  if (!found) return undefined;
  if (textStart < src.length) parts.push({ type: 'math', content: src.slice(textStart) });
  return parts;
}
