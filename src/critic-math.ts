import { criticSpanAt, type CriticSpan } from './inline-syntax';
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
export function splitCriticMarkupInMath(src: string): CriticMathPart[] | undefined {
  if (!CRITIC_MATH_OPENER_RE.test(src)) return undefined;
  src = restoreCriticLineBreaks(src);
  const parts: CriticMathPart[] = [];
  let from = 0;
  for (const { start, end, contentStart, contentEnd, ...span } of criticMathSpans(src)) {
    if (start > from) parts.push({ type: 'math', content: src.slice(from, start) });
    const credit = 'metadata' in span && span.metadata ? { metadata: span.metadata } : {};
    if (span.kind === 'substitution') {
      parts.push({ type: span.kind, oldContent: src.slice(contentStart, span.separator),
        newContent: src.slice(span.separator + 2, contentEnd), ...credit });
    } else {
      parts.push({ type: span.kind, content: src.slice(contentStart, contentEnd), ...credit });
    }
    from = end;
  }
  if (parts.length === 0) return undefined;
  if (from < src.length) parts.push({ type: 'math', content: src.slice(from) });
  return parts;
}

type CriticMathSpan = Extract<CriticSpan, { kind: 'addition' | 'deletion' | 'highlight' | 'comment' | 'substitution' }> & { start: number };

/** The CriticMarkup spans of an equation's text, in order, each with where
 *  its opener starts */
export function criticMathSpans(src: string): CriticMathSpan[] {
  if (!CRITIC_MATH_OPENER_RE.test(src)) return [];
  // Each opener's closer, and a substitution's ~>, from one search of the
  // equation for each, as each unclosed opener searched the rest of it
  const state = { src, posMax: src.length }, spans: CriticMathSpan[] = [];
  for (let pos = 0; pos < src.length - 2;) {
    // A {x} is LaTeX's, as in e^{x}{>>note<<}
    const span = src.charAt(pos) !== '{' || isEscapedAt(src, pos) || resolvedMarkerAt(src, pos) ? undefined : criticSpanAt(state, pos);
    if (!span || span.kind === 'range_start' || span.kind === 'range_end' || (span.kind === 'comment' && span.id !== undefined)) {
      pos++;
      continue;
    }
    spans.push({ ...span, start: pos });
    pos = span.end;
  }
  return spans;
}
