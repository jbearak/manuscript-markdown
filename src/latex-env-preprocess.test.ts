import { describe, test, expect } from 'bun:test';
import { wrapBareLatexEnvironments, wrapBareLatexEnvironmentsWithLines, DISPLAY_MATH_ENVIRONMENTS } from './latex-env-preprocess';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';
import JSZip from 'jszip';
import { convertMdToDocx } from './md-to-docx';
import { convertDocx } from './converter';
import { renderWithPlugin } from './test-helpers';
import { scanOrientationDirectives } from './orientation-scan';
import MarkdownIt from 'markdown-it';
import { manuscriptMarkdownPlugin } from './preview/manuscript-markdown-plugin';
import { vscodeMath } from './preview-math-read';
import { wrapBareLatexEnvironmentsWithMap } from './preview/preprocess-with-map';
import { preprocessFootnotesWithMap } from './preview/preview-footnotes';
import { preprocessBlocks } from './block-preprocess';
import { maskFrontmatter } from './frontmatter';

describe('wrapBareLatexEnvironments', () => {
	test('wraps a bare equation environment', () => {
		const input = '\\begin{equation}\nx = 1\n\\end{equation}';
		expect(wrapBareLatexEnvironments(input)).toBe(
			'$$\\begin{equation}\nx = 1\n\\end{equation}$$'
		);
	});

	// A backslash and two dollar signs: an escaped dollar sign, which opens
	// no math, and a dollar sign
	const escaped = '\\$' + '$';
	const display = '$' + '$';
	test.each([
		['in it', '\\begin{equation}\na ' + escaped + ' b\n\\end{equation}\n'],
		['before it and after it', 'Costs ' + escaped + '5.\n\n\\begin{equation}\na\n\\end{equation}\n\nAnd ' + escaped + '6.\n'],
		['before it, with display math after it', 'Costs ' + escaped + '5.\n\n\\begin{equation}\na\n\\end{equation}\n\n' + display + 'x' + display + '\n'],
	])('wraps an environment with an escaped dollar sign before a dollar sign %s', (_name, input) => {
		// The scan for display math paired the escaped one's two with the
		// next two, so the environment between them was left as it was
		const result = wrapBareLatexEnvironments(input);
		expect(result).toContain(display + '\\begin{equation}');
		expect(result).toContain('\\end{equation}' + display);
	});

	test('leaves an environment in display math with an escaped dollar sign before a dollar sign before it in the math', () => {
		// Which closes no math, so the environment is the math's
		const input = display + '\na ' + escaped + '\n\\begin{equation}\nx\n\\end{equation}\n' + display + '\n';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('wraps a bare align* environment', () => {
		const input = '\\begin{align*}\na &= b \\\\\nc &= d\n\\end{align*}';
		expect(wrapBareLatexEnvironments(input)).toBe(
			'$$\\begin{align*}\na &= b \\\\\nc &= d\n\\end{align*}$$'
		);
	});

	test('wraps all known display-math environments', () => {
		for (const env of DISPLAY_MATH_ENVIRONMENTS) {
			const input = '\\begin{' + env + '}\ncontent\n\\end{' + env + '}';
			const result = wrapBareLatexEnvironments(input);
			expect(result).toContain('$$\\begin{' + env + '}');
			expect(result).toContain('\\end{' + env + '}$$');
		}
	});

	test('wraps environment with up to 3 spaces indent', () => {
		const input = '   \\begin{equation}\n   x = 1\n   \\end{equation}';
		const result = wrapBareLatexEnvironments(input);
		expect(result).toContain('$$\\begin{equation}');
		expect(result).toContain('\\end{equation}$$');
	});

	test('wraps multi-line environment with blank lines (collapses them)', () => {
		const input = '\\begin{align}\na &= b \\\\\n\nc &= d\n\\end{align}';
		const result = wrapBareLatexEnvironments(input);
		expect(result).toBe('$$\\begin{align}\na &= b \\\\\nc &= d\n\\end{align}$$');
	});

	test('collapses 3+ consecutive newlines to a single newline', () => {
		const input = '\\begin{align}\na &= b \\\\\n\n\nc &= d\n\\end{align}';
		const result = wrapBareLatexEnvironments(input);
		expect(result).toBe('$$\\begin{align}\na &= b \\\\\nc &= d\n\\end{align}$$');
	});

	test('wraps nested environments (equation wrapping aligned)', () => {
		const input = '\\begin{equation}\n\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}\n\\end{equation}';
		const result = wrapBareLatexEnvironments(input);
		expect(result).toBe(
			'$$\\begin{equation}\n\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}\n\\end{equation}$$'
		);
	});

	test('handles multiple environments in one document', () => {
		const input = 'Text before\n\n\\begin{equation}\nx = 1\n\\end{equation}\n\nMiddle text\n\n\\begin{align}\na &= b\n\\end{align}\n\nText after';
		const result = wrapBareLatexEnvironments(input);
		expect(result).toContain('$$\\begin{equation}\nx = 1\n\\end{equation}$$');
		expect(result).toContain('$$\\begin{align}\na &= b\n\\end{align}$$');
		expect(result).toContain('Text before');
		expect(result).toContain('Middle text');
		expect(result).toContain('Text after');
	});

	test('does NOT wrap unknown environments (figure, document)', () => {
		const input = '\\begin{figure}\ncontent\n\\end{figure}';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('does NOT wrap inside fenced code blocks', () => {
		const input = '```\n\\begin{equation}\nx = 1\n\\end{equation}\n```';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('does NOT wrap inside inline code', () => {
		const input = 'Use `\\begin{equation}...\\end{equation}` for display math';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('does NOT wrap inside HTML comments', () => {
		const input = '<!-- \\begin{equation}\nx = 1\n\\end{equation} -->';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('does NOT wrap inside existing $$ blocks', () => {
		const input = '$$\n\\begin{equation}\nx = 1\n\\end{equation}\n$$';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('does NOT wrap inside CriticMarkup additions', () => {
		const input = '{++\n\\begin{equation}\nx = 1\n\\end{equation}\n++}';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('does NOT wrap inside CriticMarkup deletions', () => {
		const input = '{--\n\\begin{equation}\nx = 1\n\\end{equation}\n--}';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('does NOT wrap inside CriticMarkup comments', () => {
		const input = '{>>\n\\begin{equation}\nx = 1\n\\end{equation}\n<<}';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('does NOT wrap inside CriticMarkup highlights', () => {
		const input = '{==\n\\begin{equation}\nx = 1\n\\end{equation}\n==}';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('does NOT wrap inside CriticMarkup substitutions', () => {
		const input = '{~~\n\\begin{equation}\nx = 1\n\\end{equation}\n~>new~~}';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('fast path: text without \\begin{ is unchanged', () => {
		const input = 'Just some text with $x = 1$ and $$y = 2$$';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('does not wrap \\begin with 4+ spaces indent (code block by CommonMark rules)', () => {
		const input = '    \\begin{equation}\n    x = 1\n    \\end{equation}';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});

	test('wraps environment preceded by text on previous line', () => {
		const input = 'Consider:\n\\begin{equation}\nx = 1\n\\end{equation}';
		const result = wrapBareLatexEnvironments(input);
		expect(result).toBe('Consider:\n$$\\begin{equation}\nx = 1\n\\end{equation}$$');
	});

	test('does not double-wrap already-wrapped environments', () => {
		const input = '$$\\begin{equation}\nx = 1\n\\end{equation}$$';
		expect(wrapBareLatexEnvironments(input)).toBe(input);
	});
});

describe('wrapBareLatexEnvironments in time linear in the text', () => {
	// Each environment was checked against the zones to leave alone from the
	// first, searched the text to its end for its \end where none was, and
	// built the text again with its block wrapped, and each opener of a
	// comment or a CriticMarkup span without its end searched the text to
	// its end, so a text of many took time in the square of their number
	test.each([
		['environments between code spans', 'a `c` b\n\n\\begin{equation}\nx\n\\end{equation}\n\n', 2],
		['environments without their ends', '\\begin{equation}\nx\n\n', 0],
		['CriticMarkup openers without their closers', 'p {++ a\n\n\\begin{equation}\nx\n\\end{equation}\n\n', 2],
		// Each searched for its matching <<} to the text's end
		['CriticMarkup comments without their closers', 'p {>> a {#a>> b {>> c {#b>> d {>> e {#c>> f\n\n\\begin{equation}\nx\n\\end{equation}\n\n', 2],
		['comments without their ends', 'p <!-- a\n\n\\begin{equation}\nx\n\\end{equation}\n\n', 2],
		// Each skipped as in code, with closers after the environment
		['openers in code blocks', '```\n<!--\n{++\n{>>\n{#a>>\n```\n\n\\begin{equation}\nx\n\\end{equation}\n\n<!-- c --> ++} <<}\n\n', 2],
	])('wraps a text of %s', (_name, unit, wrapped) => {
		expect(wrapBareLatexEnvironments(unit.repeat(2)).split('$' + '$').length - 1).toBe(wrapped * 2);
		const time = (n: number) => {
			const text = unit.repeat(n);
			return fastestRun(() => wrapBareLatexEnvironmentsWithLines(text));
		};
		expect(growthOverSixteenfold(time, 1000)).toBeLessThan(GROWTH_LIMIT);
	}, 60000);
});

describe('a bare environment after an opener in a code block, or a comment\'s that no HTML block holds', () => {
	const env = '\\begin{equation}\nx\n\\end{equation}';
	const display = '$' + '$';
	// The preview's HTML, with VS Code's math
	const previewed = (text: string) => {
		const md = new MarkdownIt({ html: true });
		vscodeMath(md);
		return md.use(manuscriptMarkdownPlugin).render(text);
	};
	// An opener in a code block, and a closer after the environment, a
	// directive's own --> too
	const cases: Array<[string, string]> = [
		['a <!-- in a paragraph before an HTML block', 'p <!-- q\n\n<p>r</p>\n\n' + env + '\n\n<!-- c -->\n'],
		['a <!-- in a paragraph before a directive', 'p <!-- q\n\n' + env + '\n\n<!-- table-digits: 2 -->\n\n<table><tr><td>1</td></tr></table>\n'],
		['an empty comment', 'p <!--> q\n\n' + env + '\n\n<!-- c -->\n'],
		['a <!-- in a paragraph before a comment in another\'s text', 'p <!-- q\n\n' + env + '\n\nr <!-- c --> s\n'],
		['a <!-- in a paragraph before an arrow', 'p <!-- q\n\n' + env + '\n\nX --> Y\n'],
		['a <!-- in a heading before a comment in its paragraph', '# p <!-- q\n' + env + '\n\n- a <!-- c -->\n'],
		['a <!-- in a table before a comment in another\'s cell', '| <!-- a |\n| - |\n\n' + env + '\n\n| 1 <!-- c --> | 2 |\n| - | - |\n'],
		['a <!-- in a list item before a comment in the next', '- p <!-- q\n\n' + env + '\n\n- r <!-- c -->\n'],
		['a <!-- in code in a paragraph', 'Use `<!--` here.\n\n' + env + '\n\nr <!-- c --> s\n'],
		['a <!-- in a paragraph, with every private-use character in the comment', 'p <!-- q\n\n' + env + '\n\n<!-- ' + Array.from({ length: 6400 }, (_, k) => String.fromCharCode(0xE000 + k)).join('') + ' -->\n'],
		['a <!-- in a paragraph, with a private-use character in the comment', 'p <!-- q\n\n' + env + '\n\n<!-- \uE002 -->\n'],
		['an HTML comment\'s opener in a fenced code block', '```\n<!--\n```\n\n' + env + '\n\n<!-- landscape -->\n\nText\n\n<!-- /landscape -->\n'],
		['an HTML comment\'s opener after a > in a fenced code block', '```\nx > y\n<!--\n```\n\n' + env + '\n\n<!-- c -->\n'],
		['an HTML comment\'s opener in an indented code block', '    <!--\n\n' + env + '\n\n<!-- c -->\n'],
		['an insertion\'s opener in a fenced code block', '```\n{++\n```\n\n' + env + '\n\nz ++}\n'],
		['a deletion\'s opener in an indented code block', '    {--\n\n' + env + '\n\nz --}\n'],
		['a CriticMarkup comment\'s opener in a fenced code block', '```\n{>>\n```\n\n' + env + '\n\nz <<}\n'],
		['a CriticMarkup comment\'s opener by ID in a fenced code block', '```\n{#a>>\n```\n\n' + env + '\n\nz <<}\n'],
	];

	test.each([
		['over lines', 'p <!-- a\n' + env + '\ne --> f\n'],
		['over a paragraph break in a tracked change', 'p <!-- a {++b\n\nc++} d\n' + env + '\ne --> f\n'],
		['over one in a comment\'s range', '{==p <!-- a\n\nb==} d\n' + env + '\ne --> f\n'],
		['after one a tracked change joins to the text before', '{++a\n\n<!-- b --> c++}<!--\n' + env + '\n-->\n'],
		// Whose blank line its wrap would take out, so the comment would hide it
		['once a blank line in it is taken out', 'p <!-- q\n\\begin{equation}\nx = 1\n\ny = 2\n\\end{equation}\nso that A --> B holds.\n'],
		['that an HTML block leaves open', '<table>\n<tr><td>1</td></tr>\n</table>\n<!-- old\n' + env + '\n\nmore -->\n'],
		['that a table\'s cell leaves open', '<table>\n<tr><td>1 <!-- old\n' + env + '\n\nmore --></td></tr>\n</table>\n'],
		['over several paragraphs in an HTML block', '<!-- a\n\n' + env + '\n\ne -->\n'],
	])('leaves one alone in a comment %s', (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});

	test.each([['code', '```latex\n\\begin{equation}\n```'], ['a comment', '<!--\n\\begin{equation}\n-->']])('is wrapped after an environment\'s start in %s, which none ends', (_where, before) => {
		const md = (equation: string) => before + '\n\np <!-- q\n\n' + equation + '\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md(env))).toBe(md('$' + '$' + env + '$' + '$'));
	});

	test.each([
		['an environment over a blank line', 'p <!-- q\n' + env.replace('x', 'x\n\ny') + '\n\nmid'],
		['a tracked change', '{++New.++}{>>Why?<<} Write `<!--` first.'],
		['a dollar sign', 'For $5, write `<!--` first.'],
		['a tag', 'Write<br>`<!--` first.'],
		['an unpaired backtick', 'Write ``<!--` first.'],
		['an indent', '  Write `<!--` first.'],
	])('is wrapped after an opener whose paragraph has %s', (_what, before) => {
		const md = (equation: string) => before + '\n\n' + equation + '\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md(env)).replace(/(?<=^p <!-- q\n)\$\$|\$\$(?=\n\nmid)/g, '')).toBe(md(display + env + display));
	});

	test('one that would go on over a table is wrapped from the last start before its end, as the wrap would take the text after it into the table', () => {
		const md = (equation: string) => 'Write <!-- first.\n\n\\begin{equation}\nstarts one.\n\n| a |\n| - |\n| 1 |\n\n' + equation + '\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md(env))).toBe(md('$' + '$' + env + '$' + '$'));
		const over = md('\\begin{aligned}\nx\n\n| a |\n| - |\n\n\\end{aligned}');
		expect(wrapBareLatexEnvironments(over)).toBe(over);
	});

	test('one under a table\'s row stays as it is, as its wrap would take the text after it into the table', () => {
		const md = '| a |\n| - |\n| <!-- |\n\\begin{equation}\na\n\nb\n\\end{equation}\nso it follows.\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});

	// Which the preview would take the text after it into, up to the next fence
	test.each([
		['on one line, before a space', '\\begin{equation}x\\end{equation} '],
		['on one line, before text', '\\begin{equation}x\\end{equation}, where x is one.'],
		['over lines, before text', env + ' where x is one.'],
		// Or would read the text around it otherwise
		['before a line that would start a list', env + '\n1990. It holds.'],
		['before a line of text', env + '\nwhere x is one.'],
		['in emphasis', '*Let\n' + env + '\nhold.*'],
		['in a link', '[Let\n' + env + '\nhold](https://example.org)'],
		['in inline math', display[0] + '\n' + env + '\n' + display[0]],
		['in an underlined heading', env + '\n---'],
		['under a quote\'s line', '> note\n' + env],
		// Whose fences would be math's in its text, and whose change or comment
		// Word would lose
		['with an escaped dollar sign right before math in it', env.replace('x', () => '\\text{costs \\' + display + 'x$ each}')],
		['with a comment over a blank line in it', env.replace('x', 'x {>>first\n\nsecond<<}')],
		['with a change over a blank line in it', env.replace('x', 'x {++a\n\nb++}')],
		['after display math the preview ends elsewhere', display + 'a' + display + ' b\n\n' + env],
		['after display math with an escaped dollar sign right before another', display + '\nx \\text{\\' + display + 'y$}\n' + display + '\n\n' + env],
		// Whose fences would change how text elsewhere is read
		['after a fence in code and one in text', 'Use `' + display + '` or ' + display + ' here.\n\nFirst.{++\nSecond.++}\n\n' + env],
		// Which would take the note, the comment or the citation out of the paper
		['with a no-break space alone on the line after it', env + '\n\u00a0'],
		['with a note\'s mark in it', env.replace('x', 'x[^a]') + '\n\nSecond.[^b]\n\n[^a]: A note.\n[^b]: B note.'],
		['with a comment\'s text in it', '{#n}Rate{/n}\n\n' + env.replace('x', 'x % {#n>>Check units.<<}')],
		['with an insertion after a charge in it', 'z = x^{2{++} + y^{2++}}'.replace(/^/, '\\begin{equation}\n') + '\n\\end{equation}'],
		['with a highlight in it', env.replace('x', 'y = ==x== + b')],
		['with a link in it', env.replace('x', 'y = 1 \\text{[source](https://example.org)}')],
		['with a highlight and a substitution in it', env.replace('x', '{==m==}x + {~~b~>c~~}')],
		['with a citation in it', env.replace('x', 'x \\text{[@a]}')],
		['with a citation after a prefix in it', env.replace('x', 'x \\text{[see @a]}')],
		['with a value in it', env.replace('x', 'y = {{< var b >}} x')],
		['with the end of a comment\'s range in it', '{#n}Rate.\n\n' + env.replace('x', 'x {/n}') + '\n\n{#n>>Check units.<<}'],
		['on the line after one that ends in a line break', display + '\nx=1\n***\n    ' + display + ' So\\\n' + env],
		['in a list item only the preview reads, after display math', display + 'x=1' + display + '\n2. Substitute.\n\n   \\begin{equation}\nx=2\\end{equation}'],
		['in a list item a change over a blank line keeps open', '- {++one\n\ntwo++}\n\n  ' + env],
		['with an image whose path has spaces in it', env.replace('x', 'P(\\text{![heads](Coin (1).png)}) = 1/2')],
		['with a link by its label in it, defined after a change over lines', env.replace('x', 'n = 10\\ \\text{(see [data][sample])}') + '\n\n{>>Use a\n<pre> tag here?<<}\n[sample]: https://example.org'],
		['with a link by its label alone in it, defined right after display math', env.replace('x', 'n = 10\\ \\text{(see [sample])}') + '\n\n' + display + 'n=10' + display + '\n[sample]: https://example.org'],
		['with a web address in it', env.replace('x', 'y = \\text{see https://example.org}')], ['with a web address after an = in it', env.replace('x', 'u = \\text{source=https://example.org}')], ['with a note\'s mark in it, whose definition is out of the text', env.replace('x', 'x[^a]')],
		['with an image by its label in it, which a quote defines over two lines', env.replace('x', 'P(\\text{![coin toss]}) = 1/2') + '\n\n> [coin\n> toss]: sample.png'],
		['with a character\'s reference in it', env.replace('x', 'a \\text{ &lt; } b')],
	])('stays as it is %s', (_name, equation) => {
		const md = 'Write `<!--` first.\n\n' + equation + '\n\n# Methods\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});

	// As its fences would change how other text is read: the preview's display
	// math from one before it, or where CriticMarkup looks for a change
	test('stays as it is between two equations the preview ends elsewhere, or after a dollar sign and a comment with a change\'s start in it', () => {
		const md = (fence: string) => fence + '\\begin{equation}a\\end{equation}' + fence + ', a.\n\nWrite `<!--` first.\n\n' + env + '\n\n<!-- c -->\n\n' + fence + '\\begin{equation}b\\end{equation}' + fence + ', b.\n\n# Methods\n';
		expect(wrapBareLatexEnvironments(md(''))).toBe(md(display));
		const critic = 'It costs $5.\n\nOne <!-- {++ --> here.\n\nThen {++new++} word.\n\nWrite `<!--` first.\n\n' + env + '\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(critic)).toBe(critic);
		// Whose fence, out of a change over a blank line, the preview reads in
		// the text CriticMarkup's step leaves
		const span = (fence: string) => 'Old {--text.\n\n' + display + '\na = b--}\n' + display + '\n\nWrite `<!--` first.\n\n' + env + '\n\n<!-- c -->\n\n' + fence + '\\begin{equation}b\\end{equation}' + fence + ', b.\n\n# Methods\n';
		expect(wrapBareLatexEnvironments(span(''))).toBe(span(display));
	});

	test.each([
		['on one line', '\\begin{equation}x\\end{equation}', ''], ['over lines, before a space', env, ' '], ['before a rule', env, '\n\n---'], ['with a ++} in it', env.replace('x', 'Ca^{++}'), ''], ['with a == in it', env.replace('x', 'x == 1 -- 2'), ''],
		['with a dollar sign in its text', env.replace('x', '1 & \\text{in US\\$}'), ''], ['with a backslash before a line\'s end in it', env.replace('x', 'x \\\\\ny'), ''],
		['with a function\'s name in it', env.replace('x', 'f(x) = \\text{np.sin}(x)'), ''], ['with a factorial after a <', env.replace('x', '!n<!(n+1)'), ''], ['with brackets no line defines', env.replace('x', 'x \\in [0, 1]'), ''],
		['with a shift in it', env.replace('x', 'a = n \\mathtt{<<} 2'), ''], ['with an element\'s two indices in it', env.replace('x', 'A[i][j] + [^{14}\\mathrm{C}]'), ''], ['with a name with a dot in it', env.replace('x', '\\text{torch.no\\_grad} &= x &b; c'), ''],
		['with a name with a dot in it, over many lines', env.replace('x', '\\text{np.sin}(X) = \\begin{bmatrix}\n' + '0.123456789 & 0.123456789 \\\\\n'.repeat(500) + '\\end{bmatrix}'), ''],
	])('is wrapped %s', (_name, equation, after) => {
		const md = (equation: string) => 'Write `<!--` first.\n\n' + equation + after + '\n\n# Methods\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md(equation))).toBe(md(display + equation + display));
	});

	test.each([1, 2, 3, 4])('is wrapped after up to three spaces, and not after four: %i', spaces => {
		const indent = ' '.repeat(spaces), md = (open: string, close: string) => 'Write `<!--` first.\n\n' + indent + open + env.replace(/\n/g, '\n' + indent) + close + '\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md('', ''))).toBe(spaces < 4 ? md(display, display) : md('', ''));
	});

	test.each([['', ''], [' and another in the text', 'Use `<!--` first.\n\n'], [' and a comment in the text', '<!-- b -->\n\nUse `<!--` first.\n\n']])('is wrapped after a YAML title with one in it%s', (_more, before) => {
		const md = (equation: string) => '---\ntitle: What <!-- means\n---\n\n' + before + equation + '\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md(env))).toBe(md(display + env + display));
	});

	test('is wrapped under a YAML block with an equation in it, whose own reading is as it was', () => {
		const yaml = '---\nabstract: |\n  \\begin{align}\n  A&=B\n  \\end{align}\n---\n\n';
		const md = (equation: string) => 'Write `<!--` first.\n\n' + equation + '\n\n<!-- c -->\n';
		const output = wrapBareLatexEnvironments(yaml + md(env));
		expect(output.endsWith(md(display + env + display))).toBe(true);
		expect(output.slice(0, -md(display + env + display).length)).toBe(wrapBareLatexEnvironments(yaml + md('x')).slice(0, -md('x').length));
	});

	// A dollar sign of the YAML's, which CriticMarkup's step pairs with the
	// new fence, so it would read a change in the comment before it
	test('stays as it is where a dollar sign in the YAML would take a comment\'s text out of it', () => {
		const md = '---\ntitle: "The $5 experiment"\n---\n\nRevisions. <!-- Start an insertion with {++ -->\n\n<!-- Old model\n\n' + env + '\n\n{++Private draft.++}\n\n-->\n\nWrite `<!--` first.\n\n' + env + '\n\n<!-- end -->\n';
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});

	test.each([
		['display math and an HTML block', display + 'y = 3' + display + '\n<br>\n- Estimate <!-- old model\n\nEQ\n\n<hr>\n-->\n\nResults.\n'],
		['a change over a blank line', '1. {++Fit the model.\n\nCheck the residuals.++}\n2. <!-- old model\n\nEQ\n\n<hr>\n-->\n\nResults.\n'],
		['display math and code after an escaped backtick', 'Count the \\` character.\n' + display + 'n = 3' + display + '\n<small>\nRun `count`. <!-- old model\n\nEQ\n\n<hr>\n-->\n</small>\n\nResults.\n'],
		['a comment that ends in the next item of a list only the preview reads', 'The model is\n' + display + 'y = 3' + display + '\n2. <!-- Old step.\n3. Older step. -->\n\nWrite `<!--` first.\n\nEQ\n\n<!-- c -->\n'],
		['a comment of CriticMarkup\'s with a tag\'s start in it', 'Fit it.{>>Use a\n<pre> tag here?<<}\n\n1. <!-- Old step.\n\nEQ\n\n<hr>\n-->\n'],
		['display math, a tag and fences', 'Use `<!--` first.\n\n' + display + 'x = 1' + display + '\n<br>\n```\none\n\ntwo\n```\n\n```\n<p>Title</p>\n<!--\n```\n\nEQ\n\n<!-- end -->\n'],
		['a quote\'s marker', '> <!-- old\n\nWrite `<!--` first.\n\nEQ\n\n<hr>\n-->\n'],
		['an HTML block, past an arrow and another opener', '<p align="center">Draft</p>\n<!-- old notes\n\nIn the model A --> B.\n\nWrite `<!--` to start one.\n\nEQ\n\n<hr>\n-->\n'],
		['an environment over a blank line', '\\begin{align}\na &= b \\\\\n\ny &= x\n\\end{align}\n<small>\nSource <!-- old\n\nEQ\n\n<hr>\n-->\n</small>\n'],
		['a list item, whose block ends there', '- <!-- a\n<iframe src="x"></iframe> -->\n\nUse `<!--` first.\n\nEQ\n\n<!-- c -->\n'],
		['two rules', '\n---\n<p>Methods</p>\n<!-- old\n\n---\n\nEQ\n\n<hr>\n-->\n\nResults.\n'],
		['one that starts in an HTML block', '<p>b</p>\n<!-- old\n\n' + 'EQ' + '\n\n<hr>\n-->\n'],
		['one that starts in an HTML block after a <!-- in a paragraph', 'p <!-- q\n\n<p>b</p>\n<!-- old\n\n' + 'EQ' + '\n\n<hr>\n-->\n'],
		['one that starts in an HTML block after an equation the preview ends there', env.replace('x', 'y').replace(/^/, display).replace(/$/, display) + '\n<small>\nS <!-- old\n\n' + 'EQ' + '\n\n<hr>\n-->\n</small>\n'],
		['one that starts in an HTML block after display math, which the preview ends there', display + 'x' + display + '\n<small>\nS <!-- old\n\n' + 'EQ' + '\n\n<hr>\n-->\n</small>\n'],
		['one that starts in a <div>', '<div>\n<!-- old\n\n' + 'EQ' + '\n\n-->\n</div>\n'],
		['one that starts in a list item', '- a\n\n  <!-- old\n\n' + 'EQ' + '\n\n-->\n'],
		['one that starts after another on its line', '<!-- a --> <!--\n\n' + 'EQ' + '\n\n<!-- c -->\n'],
	])('is hidden still in a comment only the browser reads, after %s', (_what, md) => {
		// Wrapped or not, as Markdown reads it out of the comment
		const visible = (md: string) => previewed(md).replace(/<!--[^]*?(?:-->|$)/g, '');
		const base = md.replace('EQ', 'Qq'), text = md.replace('EQ', env.replace('x', 'Qq'));
		if (!visible(base).includes('Qq')) expect(visible(text)).not.toContain('Qq');
		expect(wrapBareLatexEnvironments(text).replace(display + env.replace('x', 'Qq') + display, env.replace('x', 'Qq'))).toBe(wrapBareLatexEnvironments(base).replace('Qq', env.replace('x', 'Qq')));
	});

	test('is wrapped after a backtick with no other in an earlier paragraph, and a comment in an HTML block', () => {
		for (const before of ['A backtick (`) starts code.\n\nUse `\\begin{equation}` for equations and `<!--` for comments.', '<div>\n<!-- note -->\n</div>\n\nWrite `<!--` first.', '~~~latex\n\\begin{itemize}\n<!-- a\n~~~\n\nWrite `<!--` first.']) {
			expect(wrapBareLatexEnvironments(before + '\n\n' + env + '\n\n<!-- c -->\n')).toBe(before + '\n\n' + display + env + display + '\n\n<!-- c -->\n');
		}
	});

	test('stays as it is in a paper with too many pairs of private-use characters to find one it hasn\'t', () => {
		let pairs = '';
		for (let k = 0; k < 400; k++) for (let n = 0; n < 300; n++) pairs += String.fromCharCode(0xE100 + k, 0xE100 + n);
		const md = 'Write `<!--` first.\n\n' + env + '\n\n<!-- ' + pairs + ' -->\n';
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});

	test('is wrapped where the opener\'s paragraph has an environment\'s start in code', () => {
		const md = (equation: string) => 'Use `\\begin{itemize}` for lists and `<!--` for comments.\n\n' + equation + '\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md(env))).toBe(md(display + env + display));
	});

	test.each([
		['a closed comment after an equation in its paragraph', 'Let $x$ be the mean. <!-- verify -->\n\nUse `<!--` first.'],
		['a heading right under another', '## Syntax\n### Opening one with `<!--`'],
		['a comparison with letters', 'If x<y, use `<!--` to hide the row.'],
		['a tag', 'If <b>x</b>, use `<!--` to hide the row.'],
		['emphasis of a bracket', '**(Optional)** Use `<!--` first.'],
		['a marker and two spaces', '1.  Use `<!--` first.'],
		['Japanese quote marks', '\u300C\u6CE8\u300D `<!--` first.'],
		['a rule', '***\n\n***\nUse `<!--` first.'],
		['the YAML and a fence right after it', '---\ntitle: Paper\n---\n```html\n<!--\n```\n\nUse `<!--` first.'],
		['the YAML with one in it', '---\ntitle: "What <!-- does"\n---\n\nUse `<!--` first.'],
		['a code block with one closed on its line, right under a line', 'As here:\n```html\n<!-- a note -->\n```\n\nUse `<!--` first.'],
		['a code block with one open, right under a line', 'As here:\n```html\n<!-- a note\n```\n\nUse `<!--` first.'],
		['the YAML and a fence', '---\ntitle: Paper\n---\n\n```html\n<!-- sample -->\n```\n\nUse `<!--` first.'],
		['display math with a line of text right after it', display + 'x = 1' + display + '\nwhere x is one.\n\nUse `<!--` first.'],
		['display math with a tag right after it', display + 'x = 1' + display + '\n<br>\n\nUse `<!--` first.'],
		['a comparison', 'For p<.05, use `<!--` to flag the row.'],
		['the YAML, right after it', '---\ntitle: Methods\n---\nUse `<!--` first.'],
		['strong emphasis', '***Note*** the `<!--` here.'],
		['a first line of spaces', '  \nUse `<!--` first.'],
		['an arrow and quote marks', '„x <- 1“ needs no `<!--`.'],
		['lines of spaces', 'Words.\n  \n \n\nUse `<!--` first.'],
	])('is wrapped after %s', (_what, before) => {
		const md = (equation: string) => before + '\n\n' + equation + '\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md(env))).toBe(md(display + env + display));
	});

	test('is wrapped after an environment with a list right after it, which only the preview reads', () => {
		const md = (fence: string) => fence + '\\begin{align}\nx = 1\n\\end{align}' + fence + '\n2. Two.\n\nUse `<!--` first.\n\n' + (fence && display) + env + (fence && display) + '\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md(''))).toBe(md(display));
	});

	test('is wrapped before an opener that could be a comment\'s start, and after it', () => {
		const md = (equation: string, later: string) => 'Write `<!--` first.\n\n' + equation + '\n\n' + display + 'y = 1' + display + '\nSource <!-- updated -->\n\n' + display + 'y = 1' + display + '\nSource <!-- old\n\n' + later + '\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md(env, env))).toBe(md(display + env + display, display + env + display));
	});

	test.each([
		// Which its wrap would join to the rest of the text by the end of another
		['an unclosed one\'s start before it', 'Start one with\n\\begin{equation}\nand mark a note with <!-- before it.\n\nEQ\n\nAn arrow --> follows.\n'],
		['one around the opener and its -->', '\\begin{align}\na &= b <!-- first\n\nEQ\n\nthen --> \\\\\n\\end{align}\n'],
	])('beside %s changes nothing else', (_where, md) => {
		const text = md.replace('EQ', env), wrapped = wrapBareLatexEnvironments(text);
		expect(wrapped.replace(display + env + display, env)).toBe(wrapBareLatexEnvironments(md).replace('EQ', env));
	});

	test('is found in time linear in the equations and a run of one private-use character', () => {
		const time = (n: number) => { const text = 'Write `<!--` here.\n\n' + (env + '\n\n').repeat(n) + '<!-- ' + '\uE102'.repeat(30 * n) + ' -->\n'; return fastestRun(() => wrapBareLatexEnvironments(text)); };
		expect(growthOverSixteenfold(time, 100)).toBeLessThan(GROWTH_LIMIT);
	}, 60_000);

	test.each([
		['the comments in a table\'s attributes', (n: number) => '<table>\n' + '<tr><td title="<!--">Start</td></tr>\n'.repeat(n) + '<tr><td title="-->">End</td></tr>\n</table>\n\nUse `<!--` here.\n\n' + env + '\n\n<!-- c -->\n'],
		['the openers of a paragraph', (n: number) => 'p <!-- q '.repeat(n) + '\n\n' + env + '\n\n<!-- c -->\n'],
		['the openers before one comment in a paragraph', (n: number) => 'p <!-- q '.repeat(n) + '$ -->\n\nUse `<!--` here.\n\n' + env + '\n\n<!-- c -->\n'],
		['the headings with a comment, and blank lines', (n: number) => '### Example <!-- omit from toc -->\n'.repeat(n) + '\n'.repeat(n) + 'Use `<!--` here.\n\n' + env + '\n\n<!-- c -->\n'],
		['the paragraphs with an opener', (n: number) => 'p <!-- q\n\n'.repeat(n) + env + '\n\n<!-- c -->\n'],
	])('is found in time linear in %s', (_what, text) => {
		expect(growthOverSixteenfold(n => { const md = text(n); return fastestRun(() => wrapBareLatexEnvironments(md)); }, 1_000)).toBeLessThan(GROWTH_LIMIT);
	}, 60_000);

	const afterOpener = (equation: string, before = 'Use `<!--` here.', after = '') => before + '\n\n\\begin{equation}\n' + equation + '\n\\end{equation}\n\n<!-- c -->\n' + after;

	test.each([
		['with inequalities on both sides of a command', 'x<y \\implies y>x', undefined, ''],
		['with an interval, in a paper that defines a link', 'x \\in [0, 1]', undefined, '\n[source]: https://example.org\n'],
		['in a paper whose YAML defines a command', '\\E(x) = 1', '---\nheader-includes: \\newcommand{\\E}{\\mathbb{E}}\n---\n\nUse `<!--` here.', ''],
		['with letters no label has', 'x \\in [α, β]', undefined, '\n[Δ]: https://example.org\n'],
		['after its end in code', 'x', '- End with `\\end{equation}`.\n- Use `<!--` here.', ''],
		['after an end that none starts', 'x', 'Write \\end{equation}\n- first.\n\nUse `<!--` here.', ''],
		['after display math before a quotation mark', 'x', display + 'y' + display + '\n\u00AB Ainsi \u00BB.\n\nUse `<!--` here.', ''],
		['after a byte order mark', 'x', '\uFEFFUse `<!--` here.', ''],
		['with a range before a condition', '\\begin{cases} 1 & a<x \\\\ 0 & x>b \\end{cases}', undefined, ''],
		['after a sample of one', 'x', '```latex\n\\begin{equation}\ny\n\\end{equation}\n```\n\nUse `<!--` here.', ''],
		['after a sample of display math', 'x', '```\n' + display + '\ny\n' + display + '\n```\n\nUse `<!--` here.', ''],
		['after display math with a label in code', 'x', '- Write `' + display + 'x' + display + ' {#eq-x}` for one.\n- Use `<!--` here.', ''],
		['after code between angle brackets', 'x', 'Write <`a`> or `<!--` here.', ''],
		['after an underscore that starts a line', 'x', '_ is a blank, and `<!--` opens a comment.', ''],
		['after a YAML title over lines with one in it', 'x', '---\ntitle: |\n  <!-- starts a comment\n---\n\nUse `<!--` here.', ''],
		['after one commented out', 'x', '<!--\n\\begin{equation}\ny\n\\end{equation}\n-->\n\nUse `<!--` here.', ''],
	] as [string, string, string | undefined, string][])('is wrapped %s', (_what, equation, before, after) => {
		const md = afterOpener(equation, before, after);
		const whole = '\\begin{equation}\n' + equation + '\n\\end{equation}';
		expect(wrapBareLatexEnvironments(md)).toBe(md.replace('\n\n' + whole, () => '\n\n' + display + whole + display));
	});

	test.each([
		['a highlight with an = in it', '==x = 1=={yellow}', ''],
		['a link by its label', 'n = 12 \\quad \\text{(see [data][source])}', '\n[source]: https://example.org\n'],
		['an image by its label', 'P(\\text{![heads][coin]}) = 1/2', '\n> [Coin]: sample.png\n'],
		['a link that is its label', 'n = 12 \\quad \\text{(see [source])}', '\n[source]: https://example.org\n'],
		['a link whose definition goes over lines of a quote', 'n = 12 \\quad \\text{(see [data][source])}', '\n> [source]:\n> https://example.org\n'],
		['a link whose label has a bracket', 'n = 12 \\quad \\text{(see [data][a\\]b])}', '\n[a\\]b]: https://example.org\n'],
		['an image by a label over two lines with a > in it', 'P(\\text{![age > 65]}) = 0.4', '\n[age\n    > 65]: sample.png\n'],
		['an image by a label whose small letters are others', 'P(\\text{![İstanbul]}) = 0.2', '\n[' + 'İstanbul'.toLowerCase() + ']: sample.png\n'],
		['a link by a label that starts as a note\'s', 'R = [^{13}C]', '\n[^{13}C]: https://example.org\n'],
		['a web address', 'n = 12 \\quad \\text{(see https://example.org)}', ''],
		['one that the preview alone links', 'n = 12 \\quad \\text{(see //example.org/data)}', ''], ['one by its number', 'u = \\text{//127.0.0.1:8080/data}', ''],
		['a tag', 'x <b class="y"> z', ''],
		['math of its own', 'D = 1 \\quad \\text{if $\\frac{x}{y} > 1$}', ''], ['a subscript in its text', 'D = 1 \\quad \\text{if $x_i > 1$}', ''], ['a derivative in its text', 'D = 1 \\quad \\text{if $f\'\'(x) > 0$}', ''], ['math of signs alone', 'D = 1 \\quad \\text{if $x > 0$}', ''],
	])('stays as it is with %s, which its wrap would show as text', (_what, equation, after) => {
		const md = afterOpener(equation, undefined, after);
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});

	test.each(['\\gdef\\R{\\text{Revenue}} \\R = 10', '\\def\\R{r} \\R = 10', '\\renewcommand{\\R}{r} \\R = 10'])('stays as it is where it defines a command, which KaTeX keeps for the next: %s', equation => {
		const md = afterOpener(equation, undefined, '\nLet $x \\in \\R$.\n');
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		// Nor in a paper that defines one, on any line, which it may use
		const setter = '$$\\newcommand{\\setunit}[1]{\n' + equation.slice(0, equation.indexOf(' ')) + '}\\setunit{m}$$\n\n' + afterOpener('\\setunit{km} x = 3 \\unit');
		expect(wrapBareLatexEnvironments(setter)).toBe(setter);
		// But not one whose name starts so
		expect(wrapBareLatexEnvironments(afterOpener('a \\leftarrow b'))).toContain(display);
	});

	test('stays as it is where an HTML block leaves a comment open over it, and where a header after a blank line defines a link', () => {
		const open = (html: string) => afterOpener('\\setunit{km} d = 2\\unit', html, '\nIt is $d = 5\\unit$.\n'), hidden = open('<div>\n<!-- Old\n');
		expect(wrapBareLatexEnvironments(hidden)).toBe(hidden);
		expect(wrapBareLatexEnvironments(open('<div>\n<!-- Old -->\n</div>\n\nUse `<!--` here.'))).toContain(display + '\\begin');
		// But not where it's a block of its own, or closed on its line, or shown in a list item's text
		for (const html of ['<p>Old <!-- a --></p>', '<!-- a -->\n<!-- b\nc -->\n<!-- d\n\ne -->', '<!-- a -->\nText <!-- b', '<prediction>\n\n<!-- a\nb -->\nText <!-- c', '<!-- Old\n\n  <p>Text</p>\n-->', 'Text\n<!-- Old\n- b -->', '- Item <!-- a\n- b -->', '- <b>x</b> <!-- a -->']) expect(wrapBareLatexEnvironments(open(html + '\n\nUse `<!--` here.'))).toContain(display + '\\begin');
		// Or in the preview alone, where math before the block ends sooner, or where the browser reads its two as one
		for (const html of [display + 'd = vt' + display + '\n<small>\nSource: survey. <!-- Old\n', '> ' + display + 'd = vt' + display + '\n> <small>\n> Source: survey. <!-- Old\n', '- <div>\n  <!-- Old\n<script>\n// <!-- c -->\n</script>\n\nUse `<!--` here.',
			'1. Estimate.\n\n' + display + 'd = vt' + display + '\n2. <!-- Old\n', '> <!-- Old\n', display + 'x = 1' + display + '\n2. <!-- Old\n3. text -->\n\nUse `<!--` here.', display + 'x = 1' + display + '\n2. Item.\n   <!-- Old:\n3. Round. -->\n\nUse `<!--` here.', display + 'x = 1' + display + '\n2. <div>\n   Old <!-- a\nb -->\n\nUse `<!--` here.', '<div>\nOld <!-- a\n', display + 'x = 1' + display + '\n<small>\nSource.{>>Check.\n\nWas it?<<}</small> <!-- Old\n', '<!-- a\nb --> <!-- Old\n', '<!-- Eq. 1 -->\n' + display + 'x = 1' + display + '\n2. Open it with `<!--`.\n3. <!-- Old: a.\n4. b. -->\n\nUse `<!--` here.', '<pre>\ny\n</pre> <!-- Old:\n<iframe src="v"></iframe> -->\n\nUse `<!--` here.', '<p>Old <!-- a\nb --></p>\n\nUse `<!--` here.', display + 'x = 1' + display + '\n<small>\n<a\n  title="S"\n>\nData</a> <!-- Old\n', '1. Start with\n\n```html\n<!--\n```\n' + display + 'x = 1' + display + '\n2. <!-- Old\n', display + 'x = 1' + display + '\n2. <pre>\n\n   Old <!-- a\n', display + '\n<br>\n' + display + '\n<!-- a --> <!-- b\n> -->\n\nUse `<!--` here.', 'Use `<!--` here.\n' + display + 'x = 1' + display + '\n2. <!-- Old\n', '<!-- a --> <!-- Old\n', '<pre>\n\n<!-- Old\n\n</pre>\n']) expect(wrapBareLatexEnvironments(open(html))).toBe(open(html));
		// Nor in Word, where two rules after the header are none
		const rules = '---\ntitle: T\n---\n---\n\n<div>\n<!-- Old\n\n---\n\n' + env + '\n\n<hr>\n-->\n</div>\n';
		expect(preprocessBlocks(maskFrontmatter(rules)).output).not.toContain(display);
		const link = afterOpener('p = 1 \\quad \\text{(see [CDC])}', '---\ntitle: T\n---\u00A0\n\n[CDC]: https://www.cdc.gov/\n\n---\n\nUse `<!--` here.\n');
		expect(wrapBareLatexEnvironments(link)).toBe(link);
		const header = '\n---\ntitle: T\nabstract: |\n  We used [CDC].\n\n  [CDC]: https://www.cdc.gov/\n---\n\n' + afterOpener('p = 1 \\quad \\text{(see [CDC])}');
		expect(wrapBareLatexEnvironments(header)).toBe(header);
	});

	test('in a note stays as it is', async () => {
		const paper = 'Text.[^1]\n\n<p>Appendix</p>\n<!-- Old\n\nRemoved.\n-->\n\n[^1]: Use `<!--` first.\n\n    \\begin{equation}\n    d = vt\n    \\end{equation}\n\n    <!-- c -->\n';
		expect(wrapBareLatexEnvironmentsWithMap(preprocessFootnotesWithMap(paper).output).output).not.toContain(display);
		expect(await (await JSZip.loadAsync((await convertMdToDocx(paper)).docx)).file('word/footnotes.xml')!.async('string')).not.toContain('<m:oMath>');
	});

	test('is found in time linear in the math on a line before one of spaces', () => {
		const time = (n: number) => { const text = (display + 'x' + display + ' ').repeat(n) + '\n' + ' '.repeat(4 * n) + '\n\n' + afterOpener('x'); return fastestRun(() => wrapBareLatexEnvironments(text)); };
		expect(growthOverSixteenfold(time, 1_000)).toBeLessThan(GROWTH_LIMIT);
	}, 60_000);

	test('is wrapped but for those between a line of display math with more after it and the next one', () => {
		const eq = (k: number, fence = '') => '\n\n' + fence + env.replace('x', 'x_' + k) + fence;
		for (const more of ['.', ' (1)', ', where E is energy.']) for (const between of [1, 2, 3, 8]) {
			const md = (fence: string) => 'Use `<!--` here.' + eq(0, fence) + '\n\n' + display + 'E = mc^2' + display + more + Array.from({ length: between }, (_, k) => eq(k + 1)).join('') + '\n\n' + display + 'z = 3' + display + '\n\nFinally:' + eq(9, fence) + '\n\n<!-- c -->\n';
			expect(wrapBareLatexEnvironments(md(''))).toBe(md(display));
		}
	});

	test('is found in time linear in the escaped brackets of a paper', () => {
		const time = (n: number) => { const text = 'Use `<!--` here.\n\n\\begin{equation}\nx \\in [0, 1]\n\\end{equation}\n\n<!-- c -->\n\n```latex\n' + '\\[x_{1} = 2\\]\n'.repeat(n) + '```\n'; return fastestRun(() => wrapBareLatexEnvironments(text)); };
		expect(growthOverSixteenfold(time, 500)).toBeLessThan(GROWTH_LIMIT);
	}, 60_000);

	test('with a note\'s mark in it keeps the note, whose definition export takes out first', async () => {
		const { docx, warnings } = await convertMdToDocx('Write `<!--` first.\n\n' + env.replace('x', 'x[^a]') + '\n\n<!-- c -->\n\n[^a]: A note.\n');
		expect([(await (await JSZip.loadAsync(docx)).file('word/footnotes.xml')!.async('string')).includes('A note.'), warnings ?? []]).toEqual([true, []]);
	});

	test('is found in time linear in its inequalities with a factorial', () => {
		const time = (n: number) => { const text = 'Use `<!--` here.\n\n\\begin{align*}\n' + '!a_1 &<!b_1 \\\\\n'.repeat(n) + '\\end{align*}\n\n<!-- c -->\n'; return fastestRun(() => wrapBareLatexEnvironments(text)); };
		expect(growthOverSixteenfold(time, 500)).toBeLessThan(GROWTH_LIMIT);
	}, 60_000);

	test('is wrapped after a table whose comment has a list with samples of one', () => {
		const md = (equation: string) => '| Syntax | Example {>>Also list\n- `\\begin{equation}`\n- `\\begin{align}`<<} |\n| --- | --- |\n| Comment | `<!--` |\n\n' + equation + '\n\n<!-- c -->\n';
		expect(wrapBareLatexEnvironments(md(env))).toBe(md(display + env + display));
	});

	test('is found in time linear in its equations and link definitions', () => {
		const time = (n: number) => {
			const text = 'Use `<!--` here.\n\n' + '\\begin{equation}\nx \\in [0, 1]\n\\end{equation}\n\n'.repeat(n) + '<!-- c -->\n\n' + Array.from({ length: n }, (_, k) => '[a' + k + ']: https://example.org/' + k + '\n').join('');
			return fastestRun(() => wrapBareLatexEnvironments(text));
		};
		expect(growthOverSixteenfold(time, 500)).toBeLessThan(GROWTH_LIMIT);
	}, 60_000);

	test('is found in time linear in the math on a line', () => {
		for (const math of [display + 'x' + display, '\\begin{pmatrix}x\\end{pmatrix}']) {
			const time = (n: number) => { const text = '```html\n<table>' + ('<tr><td>' + math + '</td></tr>').repeat(n) + '</table>\n\n```\n\n' + afterOpener('x'); return fastestRun(() => wrapBareLatexEnvironments(text)); };
			expect(growthOverSixteenfold(time, 2_000)).toBeLessThan(GROWTH_LIMIT);
		}
	}, 60_000);

	test('is found in time linear in a tag\'s name before inline math', () => {
		const time = (n: number) => { const text = 'p <' + 'a'.repeat(n) + '/> $x$\n\np <!-- q\n\n' + env + '\n\n<!-- c -->\n'; return fastestRun(() => wrapBareLatexEnvironments(text)); };
		expect(growthOverSixteenfold(time, 4_000)).toBeLessThan(GROWTH_LIMIT);
	}, 60_000);

	test('is found in time linear in the openers in a table under a row of quote markers', () => {
		const text = (n: number) => '>'.repeat(n) + ' a | b\n---|---\n' + '{++a '.repeat(n) + ' | x\nend++} | y\n\nWrite `<!--` here.\n\n' + env + '\n\n<!-- c -->\n';
		const start = performance.now();
		expect(wrapBareLatexEnvironments(text(30_000))).not.toBe(text(30_000));
		expect(performance.now() - start).toBeLessThan(1_500);
	});

	test('is found in time linear in the openers on a line of code or a table', () => {
		for (const [before, after] of [['```\n', '\n```\n\n'], ['| a |\n| - |\n| ', ' |\n\n']]) {
			const time = (n: number) => { const text = before + '<!-- '.repeat(n) + after + env + '\n\n<!-- c -->\n'; return fastestRun(() => wrapBareLatexEnvironments(text)); };
			expect(growthOverSixteenfold(time, 8_000)).toBeLessThan(GROWTH_LIMIT);
		}
	}, 60_000);

	test.each(cases)('wraps it after %s, which is text', (_name, md) => {
		// The scan read the opener as one, so its zone, to the closer after
		// the environment, held the environment, which export wrote as text
		expect(wrapBareLatexEnvironments(md)).toContain(display + env + display);
	});

	test.each(cases)('exports it after %s as an equation, which the preview shows', async (_name, md) => {
		const { docx } = await convertMdToDocx(md);
		const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
		expect(xml).toContain('<m:oMath');
		expect(xml).not.toContain('begin{equation}');
		const once = (await convertDocx(docx)).markdown;
		expect(once).toContain(display + '\nx\n' + display);
		expect((await convertDocx((await convertMdToDocx(once)).docx)).markdown).toBe(once);
		expect(renderWithPlugin(md)).toContain(display + env + display);
	});

	// The code regions read no HTML, math, links or blocks' ends, so they
	// pair a backtick in a construct export reads first, or in a block
	// before, with a later one, in a comment's or a span's text, whose
	// opener export reads. An opener in a code span is left as on main
	test.each([
		['in another comment', 'p <!-- ` --> <!-- `\n' + env + '\n-->\n'],
		['in a tag\'s attribute, before a comment', '<b title="`"> <!-- c `\n' + env + '\n-->\n'],
		['in a tag\'s attribute, before an insertion', '<b title="`"> {++c `\n' + env + '\n++}\n'],
		['in an equation', '$a`b$ <!-- c `\n' + env + '\n-->\n'],
		['in a link\'s destination', '[a](x`y) {++ c `\n' + env + '\n++}\n'],
		['in a highlight', '==a`b== <!-- c `\n' + env + '\n-->\n'],
		['in an insertion', '{++a`b++} <!-- c `\n' + env + '\n-->\n'],
		['in a citation', '[@a`b] <!-- c `\n' + env + '\n-->\n'],
		['in a heading before', '# h `\n\np <!-- c `\n' + env + '\n-->\n'],
		['in a link linkify reads', 'http://x.org/` <!-- c `\n' + env + '\n-->\n'],
	])('leaves it in a comment or a span after a backtick %s, as before', async (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		const once = (await convertDocx((await convertMdToDocx(md)).docx)).markdown;
		expect(once).toContain('begin{equation}');
		expect(once).not.toContain(display);
		expect((await convertDocx((await convertMdToDocx(once)).docx)).markdown).toBe(once);
		expect(renderWithPlugin(md)).not.toContain(display);
	});

	test.each([
		['an HTML comment', '```\n<!--\n```\n\n<!--\n' + env + '\n-->\n'],
		['an insertion', '```\n{++\n```\n\n{++\n' + env + '\n++}\n'],
		['a CriticMarkup comment by ID', '```\n{#a>>\n```\n\n{#a>>\n' + env + '\n<<}\n'],
	])('leaves it in %s after the same opener in a code block, as before', (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});
});

describe('a stray fence of two dollar signs before display math', () => {
	const D = '$' + '$';
	const aligned = '\\begin{aligned}\na &= b\n\\end{aligned}';
	const equation = D + '\n' + aligned + '\n' + D + '\n';
	// Each fence in the text paired with the next, so one that opens no
	// equation paired with the opening fence of the display math after it,
	// whose environment, out of each zone, was wrapped again: Word got an
	// empty equation, the environment as text, and another empty one
	const strays: Array<[string, string]> = [
		['in a fenced code block', '```\nx = ' + D + '\n```\n'],
		['in a fenced code block of ~', '~~~sh\necho ' + D + '\n~~~\n'],
		['in an indented code block', '    echo ' + D + '\n'],
		['in a code span', 'Use `' + D + '` here.\n'],
		['in an HTML comment', '<!-- ' + D + ' -->\n'],
		['in an HTML comment in a paragraph', 'Text <!-- ' + D + ' --> more.\n'],
		['in a line of text', 'A ' + D + ' sign.\n'],
		['in a URL', 'See http://x.org/' + D + ' here.\n'],
		['in a heading', '# Cost ' + D + '\n'],
		['in a list item', '- a ' + D + '\n'],
		['in a quote', '> a ' + D + '\n'],
		['in a table\'s cell', '| a ' + D + ' | b |\n| - | - |\n| c | d |\n'],
		['in an HTML block', '<div>\nx ' + D + '\n</div>\n'],
		['between two inline equations', '$x' + D + 'y$\n'],
		['in an insertion', '{++a ' + D + ' b++}\n'],
		['in a CriticMarkup comment', 'Text{>>a ' + D + '<<}.\n'],
	];

	test.each(strays)('leaves an environment in it as it is after one %s', (_name, stray) => {
		const md = stray + '\n' + equation + '\n' + D + '\nx\n' + D + '\n\n' + equation;
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});

	test.each(strays)('wraps a bare environment after one %s', (_name, stray) => {
		// Which an unclosed fence's zone, to the text's end, held
		const md = stray + '\n\\begin{equation}\nx\n\\end{equation}\n';
		expect(wrapBareLatexEnvironments(md)).toContain(D + '\\begin{equation}\nx\n\\end{equation}' + D);
	});

	test.each(strays.filter(([name]) => ['in a fenced code block', 'in an indented code block', 'in a code span', 'in an HTML comment', 'in a line of text', 'between two inline equations'].includes(name)))(
		'exports each equation with an environment after one %s as that equation, which the preview shows', async (_name, stray) => {
			const md = stray + '\n' + equation + '\nText.\n\n' + equation;
			const { docx } = await convertMdToDocx(md);
			const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
			const equations = [...xml.matchAll(/<m:oMath>([\s\S]*?)<\/m:oMath>/g)].map(match => match[1]);
			// Each display equation's, and the two inline equations' one
			expect(equations).toHaveLength(stray.startsWith('$x') ? 3 : 2);
			for (const omml of equations) expect(omml).toMatch(/<m:t[^>]*>[^<]*\S/);
			expect(xml).not.toContain('begin{aligned}');
			const once = (await convertDocx(docx)).markdown;
			expect(once.split(equation).length - 1).toBe(2);
			expect((await convertDocx((await convertMdToDocx(once)).docx)).markdown).toBe(once);
			expect(renderWithPlugin(md)).not.toContain(D + '\\begin{aligned}');
		});

	test('leaves an environment in display math as it is after a run of three dollar signs in a line of text', () => {
		const md = 'Run ' + D + '$ here.\n\n' + equation;
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});

	// As on main
	test.each([
		['in a list item', '- ' + D + '\n  ' + aligned.replace(/\n/g, '\n  ') + '\n  ' + D + '\n'],
		['in a quote', '> ' + D + '\n> ' + aligned.replace(/\n/g, '\n> ') + '\n> ' + D + '\n'],
		['in a note, read as a whole', 'Text[^1].\n\n[^1]: ' + D + '\n    ' + aligned.replace(/\n/g, '\n    ') + '\n    ' + D + '\n'],
		['in a table\'s cell', '| ' + D + 'x' + D + ' | b |\n| - | - |\n| c | d |\n\n' + equation],
		['in an HTML block', '<div>\n' + D + '\n' + aligned + '\n' + D + '\n</div>\n'],
		['with text on its fences\' lines', 'See ' + D + '\n' + aligned + '\n' + D + ' here.\n'],
		['after display math on one line', D + 'x' + D + '\n\n' + equation],
		['after escaped dollar signs', 'Costs \\$\\$ here.\n\n' + equation],
		['with a CriticMarkup span over a blank line in it', D + '\na {++b\n\nc++} d\n' + aligned + '\n' + D + '\n'],
		['with a blank line in the environment', D + '\n' + aligned.replace('\n\\end', '\n\n\\end') + '\n' + D + '\n'],
		['without its closing fence, at the text\'s end', 'Text.\n\n' + D + '\n' + aligned + '\n'],
		['after another', equation + '\n' + equation + '\n' + D + '\nx\n' + D + '\n\n' + equation],
	])('leaves an environment in display math %s as it is', (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});

	test('reads a fence in a code span after the opening fence of display math as its closer, as export does, as before', () => {
		// So the fence after the environment opens no equation
		const md = D + '\na `' + D + '` b\n' + aligned + '\n' + D + '\n';
		expect(wrapBareLatexEnvironments(md)).toBe(D + '\na `' + D + '` b\n' + D + aligned + D + '\n' + D + '\n');
	});

	test.each([
		['after display math', equation + '\n\\begin{equation}\nx\n\\end{equation}\n'],
		['after a note with display math, read as a whole', 'Text[^1].\n\n[^1]: ' + D + '\n    ' + aligned.replace(/\n/g, '\n    ') + '\n    ' + D + '\n\n\\begin{equation}\nx\n\\end{equation}\n'],
		['after inline equations', 'Both $a$ and $b$.\n\n\\begin{equation}\nx\n\\end{equation}\n'],
		['after a table\'s cell with display math', '| ' + D + 'x' + D + ' | b |\n| - | - |\n| c | d |\n\n\\begin{equation}\nx\n\\end{equation}\n'],
	])('wraps a bare environment %s, as before', (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toContain(D + '\\begin{equation}\nx\n\\end{equation}' + D);
	});

	// Export reads display math with a blank line before its environment as
	// two paragraphs and no equation, and VS Code's preview, whose math
	// extension reads display math from a fence at a line's start over blank
	// lines, as one equation. Wrapped, the wrap's opening fence closed the
	// preview's equation, which gave it the environment as text and an empty
	// equation. Main's pairing of the two fences holds (see mainZoneIsWrong)
	const blankBefore = D + '\nx\n\n' + aligned + '\n' + D + '\n';

	test('leaves an environment after a blank line in display math as it is, which the preview reads as one equation', () => {
		expect(wrapBareLatexEnvironments(blankBefore)).toBe(blankBefore);
		const md = new MarkdownIt({ html: true });
		vscodeMath(md);
		md.use(manuscriptMarkdownPlugin);
		const maths: string[] = [];
		const texts: string[] = [];
		const visit = (tokens: ReturnType<MarkdownIt['parse']>) => {
			for (const token of tokens) {
				if (token.type.startsWith('math')) maths.push(token.content);
				else if (token.type === 'text') texts.push(token.content);
				if (token.children) visit(token.children);
			}
		};
		visit(md.parse(blankBefore, {}));
		expect(maths).toHaveLength(1);
		expect(maths[0]).toContain('x');
		expect(maths[0]).toContain('\\begin{aligned}');
		expect(texts.join('')).not.toContain('begin{aligned}');
	});

	test('leaves an environment after a blank line in display math as it is through Word, as on main', async () => {
		const { docx } = await convertMdToDocx(blankBefore);
		const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
		// No empty equation, and the next trip gives the same Markdown
		expect([...xml.matchAll(/<m:oMath>([\s\S]*?)<\/m:oMath>/g)].every(m => /<m:t[^>]*>[^<]*\S/.test(m[1]))).toBe(true);
		const once = (await convertDocx(docx)).markdown;
		expect((await convertDocx((await convertMdToDocx(once)).docx)).markdown).toBe(once);
	});
});

describe('dollar signs and backticks as export reads them around a bare environment', () => {
	const D = '$' + '$';
	const aligned = '\\begin{aligned}\na &= b\n\\end{aligned}';
	const bare = '\\begin{equation}\nx\n\\end{equation}';
	const wordXml = async (md: string) => {
		const { docx } = await convertMdToDocx(md);
		return (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
	};
	// Word's text, out of its equations
	const wordText = (xml: string) => [...xml.replace(/<m:oMath>[\s\S]*?<\/m:oMath>/g, '').matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map(m => m[1]).join('');

	// The zones of code spans and comments are found across the text, where
	// a backtick or a <!-- in one paragraph pairs with one in the next, which
	// markdown-it reads as no code span or comment. The display math's fences
	// pair in its paragraph's own parse, as main paired them
	test.each([
		['a backtick', 'A ` tick.\n\n' + D + '\na ` b\n' + aligned + '\n' + D + '\n'],
		['a comment\'s opener', 'a <!-- b\n\n' + D + '\nx --> y\n' + aligned + '\n' + D + '\n'],
	])('leaves an environment in display math after %s in a paragraph before it, which pairs with none there, as before', async (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		const xml = await wordXml(md);
		expect(xml.match(/<m:oMath>/g)).toHaveLength(1);
		expect(xml).not.toContain('begin{aligned}');
	});

	// Which export's inline rules read before its math rule reads the dollar
	// sign, so it opens no equation, as main wraps the environment
	test.each([
		['in a tag\'s attribute', 'Text <span title="$">cost</span>'],
		['in a tag\'s attribute without quotes', 'Text <span title=$>cost</span>'],
		['in an autolink', 'Mail <http://x.org/$y>'],
		['in a URL', 'Go http://x.org/$y'],
		['in a citation', 'Text [@a, p. $5] b'],
		['in a code span', 'Use `$` here'],
		['in a link\'s destination', 'See [a](x/$y)'],
		['in a link\'s title', 'See [a](x "t $")'],
		['in an image\'s destination', 'See ![a](x/$y.png)'],
	])('wraps an environment in a paragraph after a dollar sign %s, as before', async (_name, before) => {
		const md = before + '\n' + bare + '\n$\\alpha$ here.\n';
		expect(wrapBareLatexEnvironments(md)).toBe(before + '\n' + D + bare + D + '\n$\\alpha$ here.\n');
		expect(wordText(await wordXml(md))).not.toContain('begin{equation}');
	});

	// Each inline construct with a dollar sign in it, before an environment
	// with an inline equation after it, and after one at a paragraph's start
	test.each([
		['in a code span', '`$`'],
		['in a code span\'s equation', '`$x$`'],
		['in a code span\'s fence', '`' + D + '`'],
		['in a tag\'s attribute', '<span title="$">c</span>'],
		['in a tag\'s attribute in single quotes', '<span title=\'$\'>c</span>'],
		['in a tag\'s attribute without quotes', '<span title=$>c</span>'],
		['in a comment', '<!-- $ -->'],
		['in a comment\'s fence', '<!-- ' + D + ' -->'],
		['in an autolink', '<http://x.org/$y>'],
		['in an email\'s autolink', '<a$b@x.org>'],
		['in a URL', 'http://x.org/$y'],
		['in a link\'s destination', '[a](x/$y)'],
		['in a link\'s title', '[a](x "t $")'],
		['in a link\'s equation', '[$x$](u)'],
		['in a link\'s display math', '[' + D + 'x' + D + '](u)'],
		['in an image\'s destination', '![a](x/$y.png)'],
		['in an image\'s title', '![a](x.png "t $")'],
		['in an image\'s alt\'s equation', '![$x$](x.png)'],
		['in a citation\'s locator', '[@a, p. $5]'],
		['in a citation\'s equation', '[see @ref, $x$]'],
		['in a citation\'s prefix', '[see $x$ @ref]'],
		['in a highlight', '==cost $=='],
		['in a highlight\'s equation', '==$x$=='],
		['in a highlight with a color', '==cost $=={red}'],
		['in an insertion', '{++cost $++}'],
		['in a deletion', '{--cost $--}'],
		['in a substitution', '{~~$~>b~~}'],
		['in a CriticMarkup highlight', '{==cost $==}'],
		['in a CriticMarkup comment', '{>>cost $<<}'],
		['in a comment with an id', '{#c1>>cost $<<}'],
		['escaped', 'cost \\$'],
		['as an entity', 'cost &#36;'],
		['in an inline equation', '$x$'],
	])('exports an environment as an equation by a dollar sign %s', async (_name, construct) => {
		for (const md of ['Text ' + construct + '\n' + bare + '\n$\\alpha$ here.\n', bare + '\nText ' + construct + ' $\\alpha$.\n']) {
			const xml = await wordXml(md);
			expect(wordText(xml)).not.toContain('begin{equation}');
			const equations = [...xml.matchAll(/<m:oMath>([\s\S]*?)<\/m:oMath>/g)].map(m => m[1]);
			expect(equations.length).toBeGreaterThanOrEqual(2);
			expect(equations.every(m => /<m:t[^>]*>[^<]*\S/.test(m))).toBe(true);
		}
	});
});

describe('a bare environment its paragraph\'s own parse decides otherwise than main', () => {
	const D = '$' + '$';
	const bare = '\\begin{equation}\nx\n\\end{equation}';
	const word = async (md: string, part = 'document') => {
		const { docx } = await convertMdToDocx(md);
		const xml = await (await JSZip.loadAsync(docx)).file('word/' + part + '.xml')!.async('string');
		return {
			text: [...xml.replace(/<m:oMath>[\s\S]*?<\/m:oMath>/g, '').matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map(m => m[1]).join(''),
			equations: [...xml.matchAll(/<m:oMath>([\s\S]*?)<\/m:oMath>/g)].map(m => m[1]),
		};
	};

	// Main paired the fence in the code span with the opening fence of the
	// display math, in the paragraph after it or the same one. The
	// paragraph's own parse reads the display math
	test.each([
		['in the paragraph before', 'Use `' + D + '` here.\n\n'],
		['in the same paragraph', 'Use `' + D + '` here.\n'],
	])('leaves an environment in display math after a fence in a code span %s as it is', async (_name, before) => {
		const md = before + D + '\n' + bare + '\n' + D + '\n';
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		const { text, equations } = await word(md);
		expect(text).not.toContain('begin{equation}');
		expect(equations).toHaveLength(1);
		expect(equations[0]).toMatch(/<m:t[^>]*>[^<]*x/);
	});

	// Main's zone from the fence in the code span, which pairs with none,
	// to the text's end, held it. The paragraph's own parse reads no display
	// math over it, and with the wrap, display math from its opening fence to
	// its closing one, and the inline equation after it as before
	test('wraps an environment after a fence in a code span in its paragraph, through Word', async () => {
		const md = 'Use `' + D + '` here.\n' + bare + '\n$\\alpha$ here.\n';
		expect(wrapBareLatexEnvironments(md)).toBe('Use `' + D + '` here.\n' + D + bare + D + '\n$\\alpha$ here.\n');
		const { text, equations } = await word(md);
		expect(text).not.toContain('begin{equation}');
		expect(equations).toHaveLength(2);
	});

	// Main paired the code span's fence with the one after the environment.
	// Wrapped, the parse reads it as display math to its closing fence,
	// before that one
	test('wraps an environment with a fence right after it, after a fence in a code span', async () => {
		const md = 'Use `' + D + '` here.\n\n' + bare + D + ' b\n';
		expect(wrapBareLatexEnvironments(md)).toContain(D + bare + D + D + ' b');
		const { text, equations } = await word(md);
		expect(text).not.toContain('begin{equation}');
		expect(equations).toHaveLength(1);
	});

	// The dollar sign in the environment's comment, read as nothing, as it
	// is display math's once wrapped, opens no equation over the inline
	// equation after it
	test('wraps an environment with a dollar sign in a comment in it, before inline math, as before', async () => {
		const md = '\\begin{equation}\nx=1 % $\n\\end{equation}\nThen $\\alpha$\n';
		expect(wrapBareLatexEnvironments(md)).toContain(D + '\\begin{equation}\nx=1 % $\n\\end{equation}' + D);
		const { text, equations } = await word(md);
		expect(text).not.toContain('begin{equation}');
		expect(equations).toHaveLength(2);
		expect(equations.every(m => /<m:t[^>]*>[^<]*\S/.test(m))).toBe(true);
	});

	// Main's zone from the stray fence held each, by chance. The parse with
	// the wrap reads no display math from its opening fence to its closing
	// one, but an inline equation over it, or one from the dollar sign
	// before it to the one in it, so main's decision holds
	test.each([
		['in an inline equation over lines, after a fence in a code span', 'Use `' + D + '` here.\n\nThe matrix $\n\\begin{pmatrix}\na & b\n\\end{pmatrix}\n$ is.\n'],
		['with a dollar sign in it, after a dollar sign and a fence in a line of text', 'A ' + D + ' sign.\n\n$\n\\begin{equation}$\\end{equation}\n'],
	])('leaves an environment %s as it is, as before', (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});

	// Main paired the code span's fence with the one in the line before the
	// environment, which opens display math to the fence after it, a dollar
	// sign in it, for the paragraph's parse. Main's wrap, whose opening fence
	// is at its line's start, ends the paragraph there for VS Code's preview,
	// which reads it as its own equation, and the display math around it,
	// left as it is, as one with the dollar sign. So main's decision holds
	// (see mainsWrapsInPreview)
	test('wraps an environment in display math from a fence in a line before it, as main does, which the preview reads as its own equation', () => {
		const md = 'A `' + D + '` b.\n\nSee ' + D + ' a $\n' + bare + '\nb ' + D + ' c.\n';
		const wrapped = wrapBareLatexEnvironments(md);
		expect(wrapped).toBe('A `' + D + '` b.\n\nSee ' + D + ' a $\n' + D + bare + D + '\nb ' + D + ' c.\n');
		const preview = new MarkdownIt({ html: true });
		vscodeMath(preview);
		preview.use(manuscriptMarkdownPlugin);
		const maths: string[] = [];
		const visit = (tokens: ReturnType<MarkdownIt['parse']>) => {
			for (const token of tokens) {
				if (token.type.startsWith('math')) maths.push(token.content);
				if (token.children) visit(token.children);
			}
		};
		visit(preview.parse(md, {}));
		expect(maths).toEqual([bare]);
	});
});

describe('a bare environment in a paragraph that is not simple, as main left it', () => {
	const D = '$' + '$';
	const bare = '\\begin{equation}\nx\n\\end{equation}';
	const word = async (md: string, part = 'document') => {
		const { docx } = await convertMdToDocx(md);
		const xml = await (await JSZip.loadAsync(docx)).file('word/' + part + '.xml')!.async('string');
		return {
			text: [...xml.replace(/<m:oMath>[\s\S]*?<\/m:oMath>/g, '').matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map(m => m[1]).join(''),
			equations: [...xml.matchAll(/<m:oMath>([\s\S]*?)<\/m:oMath>/g)].map(m => m[1]),
		};
	};
	// A URL with a fence in a link's label, the environment, and the
	// closing fence. Whether export reads a link there, whose text holds
	// display math and no URL, or the URL and its fence as text, turns on
	// the link definitions export reads: a note's body, which export parses
	// on its own, reads the document's, and a definition in an insertion is
	// the insertion's text. A read of the paragraph that took a link for
	// none, or none for a link, broke the equation. The paragraph is not
	// simple, so main's decision holds
	const label = '[http://x.org/' + D + '\n' + bare + '\n' + D + '][r]';

	test('leaves an environment in display math in a reference link\'s text in a note as it is, through Word', async () => {
		const md = 'Text[^n].\n\n[r]: u\n\n[^n]: ' + label.replace(/\n/g, '\n    ') + '\n';
		expect(wrapBareLatexEnvironments(label + '\n')).toBe(label + '\n');
		const { text, equations } = await word(md, 'footnotes');
		expect(text).not.toContain('begin{equation}');
		expect(equations).toHaveLength(1);
		expect(equations[0]).toMatch(/<m:t[^>]*>[^<]*x/);
	});

	test('wraps an environment in a reference link\'s label whose definition is in an insertion, after a fence in a code span, through Word', async () => {
		const md = 'Use `' + D + '` here.\n\n{++a\n\n[r]: u\n\n++}\n\n' + label + '\n';
		expect(wrapBareLatexEnvironments(md)).toContain(D + bare + D);
		const { text, equations } = await word(md);
		expect(text).not.toContain('begin{equation}');
		expect(equations).toHaveLength(1);
		expect(equations[0]).toMatch(/<m:t[^>]*>[^<]*x/);
	});

	// preprocessCriticMarkup moves the comment's opener from its line's end
	// to the next line's start, after a blank line, and the URL's fence is in
	// what a scan reads as a link's label, which the parse after it, as it
	// finds no link, reads in the URL. A read of the paragraph that read the
	// comment's fence, or the URL's, as text made a zone that held the
	// environment
	test.each([
		['after a comment whose opener preprocessCriticMarkup moves', 'Use `' + D + '` {>>\nThe delimiter is ' + D + '.<<}\n' + bare + '\n'],
		['after a URL in what a scan reads as a link\'s label', 'Use `' + D + '`. See [https://example.org/' + D + '].\n' + bare + '\n'],
	])('wraps an environment %s, as before', async (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toContain(D + bare + D);
		const { text, equations } = await word(md);
		expect(text).not.toContain('begin{equation}');
		expect(equations).toHaveLength(1);
		expect(equations.every(m => /<m:t[^>]*>[^<]*\S/.test(m))).toBe(true);
	});

	// The scan for the image's label, in the paragraph's text, reads the
	// fence. Wrapped, the environment's opening fence closed an equation
	// from it, past the alt's ], so no image was read, and Word got an empty
	// equation and the environment as text
	test('leaves an environment after a fence in an image\'s alt in its paragraph as it is, as before', async () => {
		const md = 'Text ![' + D + '](x.png)\n' + bare + '\n$\\alpha$ here.\n';
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		const { equations } = await word(md);
		expect(equations.every(m => /<m:t[^>]*>[^<]*\S/.test(m))).toBe(true);
	});

	// Wrapped, it reads in the citation, as no display math
	test('leaves an environment in a citation over lines, after a fence in a code span, as it is, as before', () => {
		const md = 'Use `' + D + '` here.\n\nSee [@ref\n' + bare + '\n]\n';
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});
});

describe('wrapBareLatexEnvironments with stray fences in time linear in the text', () => {
	const D = '$' + '$';
	const env = '\\begin{equation}\nx\n\\end{equation}\n\n';
	// Each fence's search for its closer read on to the text's end. Each
	// text is read with an environment after it, in its last paragraph,
	// which so is read on its own, and once more with its wraps where those
	// differ from main's, and then as the preview reads it. Each row says how
	// many environments it wraps in two of its texts
	test.each([
		['fences in code before display math', '```\nx = ' + D + '\n```\n\n' + D + '\n\\begin{aligned}\na\n\\end{aligned}\n' + D + '\n\n', 0],
		// Main paired the fences of two, with a blank line between them, which
		// it left the environment between as, and wraps the other
		['fences in text before environments', 'A ' + D + ' sign.\n\n' + env, 1],
		['fences in table cells before environments', '| a ' + D + ' | b |\n| - | - |\n\n' + env, 1],
		['equations and dollar signs in one paragraph', 'x ' + D + 'y' + D + ' $a$ \\$ $5 $x' + D + 'y$ ', 0],
		['dollar signs after an opener without its closer in one paragraph', '$ ' + D + 'a' + D + ' \\$ ', 0],
		['CriticMarkup spans over blank lines in display math', D + '\na {++b\n\nc++} d\n\\begin{aligned}\na\n\\end{aligned}\n' + D + '\n\n', 0],
		// Each equation of four read from a run's dollar sign counted the
		// rest of the run
		['a run of dollar signs', D.repeat(8), 0],
		['a run of backticks', '`'.repeat(16), 0],
		['tags without their ends in one paragraph', '<a b="$ ', 0],
		['brackets in one paragraph', '[$ ', 0],
		['environments with dollar signs in them', '\\begin{equation}\na $ b % $\n\\end{equation}\n\n', 2],
		['fences in images\' alts before environments in their paragraphs', 'Text ![' + D + '](x.png)\n' + env + 'Text ![' + D + '](x.png)\n' + env, 2],
		// Which main's fences leave every other one of, and which the read
		// of the paragraph with the wraps confirms, in one read of it
		['fences in code spans before environments in one paragraph', '`' + D + '` x\n\\begin{equation}\nx\n\\end{equation}\n', 2],
		// Whose decisions, which differ from main's, the preview reads
		// otherwise: the run of four after each, which export reads as an
		// empty equation, opens display math to the next line with a fence for
		// the preview. So each takes main's decision, after one read of all,
		// and main wraps every other one
		['paragraphs the preview reads otherwise, after fences in code spans', '`' + D + '` x\n\\begin{equation}\nx\n\\end{equation}\n' + D + D + ' y\n\n', 1],
		// Whose decisions leave main's wraps, which the preview reads as their
		// own equations, so each takes main's decision, after one read of all
		['display math around main\'s wraps the preview reads as their own equations', 'A `' + D + '` b.\n\nSee ' + D + ' a $\n\\begin{equation}\nx\n\\end{equation}\nb ' + D + ' c.\n\n', 1],
	])('wraps a text of %s', (_name, unit, wrapped) => {
		const count = (text: string) => wrapBareLatexEnvironments(text).split(D + '\\begin').length - 1;
		expect(count(unit.repeat(2))).toBe(wrapped);
		const time = (n: number) => {
			const text = unit.repeat(n);
			return fastestRun(() => wrapBareLatexEnvironmentsWithLines(text + '\n' + env));
		};
		expect(growthOverSixteenfold(time, 1000)).toBeLessThan(GROWTH_LIMIT);
	}, 60000);

	test('wraps a text of a run of dollar signs after a backslash', () => {
		// Which escapes the first, so the math rule reads the run from the
		// next, in the environment's paragraph
		const time = (n: number) => {
			const text = '\\' + '$'.repeat(n) + '\n' + env;
			return fastestRun(() => wrapBareLatexEnvironmentsWithLines(text));
		};
		expect(wrapBareLatexEnvironments('\\' + '$'.repeat(9) + '\n' + env)).toContain(D + '\\begin{equation}');
		expect(growthOverSixteenfold(time, 8000)).toBeLessThan(GROWTH_LIMIT);
	}, 60000);
});

describe('a paragraph of many openers around a bare environment, which no rule of its read closes', () => {
	const D = '$' + '$';
	const env = '\\begin{equation}\nx\n\\end{equation}';
	// From each of many < with no end, html_inline searched on to the
	// paragraph's end for the end of a processing instruction or a
	// declaration, in the read of the environment's paragraph (see
	// readParagraph in latex-env-preprocess.ts), which the language server
	// runs through the orientation scan after each edit. A run of each length
	// from one to seven, with text after it
	const runs = (mark: string) => (n: number) => {
		const parts: string[] = [];
		for (let i = 0; i < n; i++) parts.push(mark.repeat(1 + i % 7) + ' a ');
		return parts.join('');
	};
	const openers: Array<[string, (n: number) => string]> = [
		['<?x', n => '<?x '.repeat(n)],
		['<!x', n => '<!x '.repeat(n)],
		['<![CDATA[', n => '<![CDATA[ '.repeat(n)],
		['<a', n => '<a '.repeat(n)],
		['</', n => '</ '.repeat(n)],
		['<!--', n => '<!-- '.repeat(n)],
		['<!-->', n => '<!--> '.repeat(n)],
		['runs of backticks', runs('`')],
		['runs of dollar signs', runs('$')],
	];
	// Before the environment, where the paragraph is not simple and its read
	// stops, after it, where the read goes on, and after it where a fence in
	// a code span before it, which main paired with none, leaves it to the
	// paragraph's own parse, which reads the paragraph again with the wrap
	const places: Array<[string, (openers: string) => string]> = [
		['before an environment in its paragraph', openers => 'Text ' + openers + '\n' + env + '\n'],
		['after an environment in its paragraph', openers => env + '\nText ' + openers + '\n'],
		['after an environment after a fence in a code span', openers => 'Use `' + D + '` x\n' + env + '\nText ' + openers + '\n'],
	];
	const rows = openers.flatMap(([name, make]) => places.map(([where, place]) => [name, where, (n: number) => place(make(n))] as const));

	test.each(rows)('reads a paragraph of many %s %s, through the wrapper and the orientation scan, in linear time', (name, where, text) => {
		// The dollar signs before it pair with its fences, as on main, and
		// those after it, which the preview reads otherwise than export, keep
		// main's decision after a fence in a code span
		const wraps = !(name === 'runs of dollar signs' && !where.startsWith('after an environment in'));
		expect(wrapBareLatexEnvironments(text(8000)).includes(D + env + D)).toBe(wraps);
		for (const work of [wrapBareLatexEnvironmentsWithLines, scanOrientationDirectives]) {
			const time = (n: number) => {
				const input = text(n);
				return fastestRun(() => work(input));
			};
			expect(growthOverSixteenfold(time, 2000)).toBeLessThan(GROWTH_LIMIT);
		}
	}, 60000);
});

describe('every shape of the probes, many times in each layout, in time linear in the text', () => {
	// Each search of the paragraph's equations, for each of its fences, from
	// the start, took time in the square of their number (see inEquation in
	// latex-env-preprocess.ts). So each shape the probes build, stray fences,
	// equations, environments, code spans, comments and the openers of the
	// preview's port, goes many times into one paragraph, with an
	// environment after each, into one after fences in code spans, whose
	// environments the paragraph's own read wraps, into a paragraph of each,
	// and into list items in a quote, 1,000 times and 16,000. Through the
	// wrapper, each grows as linear work does (see growthOverSixteenfold),
	// and so do the orientation scan the language server runs after each edit
	// and the preview's wrapper, which run the wrapper, where the paragraph's
	// read wraps, which runs every read of the wrapper's and the preview's
	// port. At 8,000 and 32,000, the same took about three minutes. Each
	// text is built again for each run
	const D = '$' + '$';
	const env = '\\begin{equation}\nx\n\\end{equation}';
	const al = '\\begin{aligned}\na &= b\n\\end{aligned}';
	const ind = (text: string, prefix: string) => text.replace(/\n/g, '\n' + prefix);
	const shapes: Array<[string, string]> = Object.entries({
		// Stray fences
		'a fenced code block': '```\nx = ' + D + '\n```', 'a code block of tildes': '~~~sh\necho ' + D + '\n~~~', 'an indented code block': '    echo ' + D,
		'a code span': 'Use `' + D + '` here.', 'a comment': '<!-- ' + D + ' -->', 'a comment in text': 'Text <!-- ' + D + ' --> more.',
		'a line of text': 'A ' + D + ' sign.', 'two inline equations': '$x' + D + 'y$', 'an insertion': '{++a ' + D + ' b++}',
		'a CriticMarkup comment': 'Text{>>a ' + D + '<<}.', 'escaped dollar signs': 'Costs \\$\\$ here.', 'inline equations': 'Both $a$ and $b$.',
		'a heading': '# Cost ' + D, 'a list item': '- a ' + D, 'a quote': '> a ' + D, 'a table': '| a ' + D + ' | b |\n| - | - |\n| c | d |',
		'a run of three': 'Run ' + D + '$ here.', 'an HTML block': '<div>\nx ' + D + '\n</div>', 'a link definition': '[a]: ' + D,
		'a comment over a blank line': 'a <!-- b ' + D + '\n\nc --> d', 'a grid table': '+-----+-----+\n| a ' + D + ' | b   |\n+-----+-----+',
		'two list items': '- a ' + D + '\n- b ' + D, 'a tag': 'A <b title="' + D + '">x</b> b.', 'a link': 'See [a](x' + D + 'y).',
		'a tag with a dollar sign': 'Text <span title="$">cost</span> b.', 'a link with a dollar sign': 'See [a](x/$y) b.',
		'a link title with a dollar sign': 'See [a](x "t $") b.', 'an autolink': 'Mail <http://x.org/$y> b.', 'a URL': 'Go http://x.org/$y b.',
		'a citation': 'Text [@a, p. $5] b.', 'a backtick': 'A ` tick.', 'a comment\'s opener': 'a <!-- b', 'backticks apart': 'A `x` and ` b.',
		'a highlight': 'Text ==cost $== b.', 'a colored highlight': 'Text ==cost $=={red} b.', 'a fence in a highlight': 'Text ==' + D + '== b.',
		'an alt': 'See ![$x$](x.png) b.', 'a fence in an alt': 'See ![' + D + '](x.png) b.', 'a citation\'s equation': 'Text [see @ref, $x$] b.',
		'a prefix\'s equation': 'Text [see $x$ @ref] b.', 'a fence in a link\'s text': 'See [' + D + '](u) b.', 'a note': 'Text[^s].\n\n[^s]: A ' + D + ' sign.',
		'a reference link': 'See [http://x.org/' + D + '][r] b.', 'a fence in a reference': 'See [a ' + D + '][nope] b.', 'a shortcut': 'See [' + D + '] b.',
		// Equations
		'display math': D + '\n' + al + '\n' + D, 'display math on one line': D + 'x' + D, 'an environment': env, 'display math in a list item': '- ' + D + '\n  ' + ind(al, '  ') + '\n  ' + D,
		'display math in a quote': '> ' + D + '\n> ' + ind(al, '> ') + '\n> ' + D, 'display math in text': 'See ' + D + '\n\\begin{cases}\na & b\n\\end{cases}\n' + D + ' here.',
		'an inline equation over lines': 'The matrix $\n\\begin{pmatrix}\na & b\n\\end{pmatrix}\n$ is.', 'a blank line in an environment': D + '\n\\begin{aligned}\na &= b\n\n\\end{aligned}\n' + D,
		'display math in a note': 'Text[^n].\n\n[^n]: ' + D + '\n    ' + ind(al, '    ') + '\n    ' + D, 'display math in a cell': '| ' + D + 'x' + D + ' | b |\n| - | - |\n| c | d |',
		'a blank line before an environment': D + '\nx\n\n' + al + '\n' + D, 'CriticMarkup over a blank line': D + '\na {++b\n\nc++} d\n' + al + '\n' + D,
		'display math in an HTML block': '<div>\n' + D + '\n' + al + '\n' + D + '\n</div>', 'a fence in a code span in display math': D + '\na `' + D + '` b\n' + al + '\n' + D,
		'a fence in a comment in display math': D + '\na <!-- ' + D + ' --> b\n' + al + '\n' + D, 'a backtick in display math': D + '\na ` b\n' + al + '\n' + D,
		'a comment\'s closer in display math': D + '\nx --> y\n' + al + '\n' + D, 'an environment after a tag': 'Text <span title="$">cost</span>\n' + env + '\n$\\alpha$ here.',
		'an environment over a highlight': '==cost $\n' + env + '\nb== $\\alpha$', 'display math in a link\'s text': '[' + D + '\n' + al + '\n' + D + '](u)',
		'display math in an alt': '![' + D + '\n' + al + '\n' + D + '](x.png)', 'display math unclosed': D + '\n' + al,
		'an environment with dollar signs': '\\begin{equation}\na $ b % $\n\\end{equation}', 'an environment with a fence': '\\begin{equation}\na ' + D + ' b\n\\end{equation}',
		'nested environments': '\\begin{equation}\n\\begin{aligned}\na\n\\end{aligned}\n\\end{equation}',
		// Code spans and comments
		'a code span alone': '`x`', 'code spans of two': '``x` y``', 'a whole comment': '<!-- x -->', 'a comment\'s closer': '-->',
		// The preview port's openers: its block rule's, at a line's start,
		// and its inline rules'
		'a fence': D, 'three fences on a line': D + ' a ' + D + ' b ' + D, 'a fence before text': D + 'x', 'a fence in a line': 'x ' + D + ' y',
		'display math in a line': 'a ' + D + 'x' + D + ' b', 'display math before a word': 'a ' + D + 'x' + D + 'y', 'an escaped fence': 'a \\' + D + ' b',
		'runs of dollar signs': '$'.repeat(3) + ' ' + '$'.repeat(4) + ' ' + '$'.repeat(5), 'a dollar sign': 'a $ b', 'a price': '$5', 'a dollar sign in a word': 'x$y',
		'a processing instruction': '<?x', 'a declaration': '<!x', 'a CDATA section': '<![CDATA[', 'a tag\'s opener': '<a', 'a closing tag\'s opener': '</',
		'a tag before a dollar sign': '<b c="d">$', 'a bracket': '[', 'an image\'s opener': '![', 'a link without its end': '[a](', 'emphasis': '*a _b **c',
	});
	const layouts: Array<[string, (shape: string) => string]> = [
		['in one paragraph', shape => shape + '\n' + env + '\n'],
		['in one paragraph after fences in code spans', shape => 'Use `' + D + '` x\n' + env + '\n' + shape + '\n'],
		['in paragraphs', shape => shape + '\n' + env + '\n\n'],
		['in list items in a quote', shape => '> - ' + ind(shape + '\n' + env, '>   ') + '\n'],
	];
	const works: Array<(text: string) => unknown> = [wrapBareLatexEnvironmentsWithLines, scanOrientationDirectives, text => wrapBareLatexEnvironmentsWithMap(text)];
	const linear = (make: (n: number) => string, through = works) => {
		for (const work of through) {
			const time = (n: number) => {
				let fastest = Infinity;
				for (let k = 0; k < 2; k++) {
					const text = make(n);
					fastest = Math.min(fastest, fastestRun(() => work(text), 1));
				}
				return fastest;
			};
			expect(growthOverSixteenfold(time, 1000)).toBeLessThan(GROWTH_LIMIT);
		}
	};

	test.each(shapes)('reads many of %s in each layout in linear time', (_name, shape) => {
		for (const [, layout] of layouts) {
			const unit = layout(shape);
			linear(n => unit.repeat(n), layout === layouts[1][1] ? works : works.slice(0, 1));
		}
	}, 120000);

	// A cache of the first fence by its text compared each text with the one
	// before, so the same text again, as another string, took time in its
	// length for each line that closed the preview's display math with a
	// fence before its end, as the lines of fences in code spans do in main's
	// wraps of display math after them (see firstFence in
	// preview-math-read.ts). So each run here follows one of an equal text
	test('reads display math after fences in code spans in one paragraph again, as another string, in linear time', () => {
		const unit = layouts[1][1](D + '\n' + al + '\n' + D);
		for (const work of works) {
			const again = (n: number) => {
				work(unit.repeat(n));
				const text = unit.repeat(n);
				return fastestRun(() => work(text), 1);
			};
			expect(growthOverSixteenfold(n => Math.min(again(n), again(n)), 1000)).toBeLessThan(GROWTH_LIMIT);
		}
	}, 120000);

	// After an environment its paragraph's read wraps, which the preview's
	// port reads with each of markdown-it's inline rules, many openers in the
	// text after it, and in an image's alt, which the image rule reads as a
	// text of its own. And a tag the extension's inline math tested again
	// before each of many dollar signs after it
	const over = 'Use `' + D + '` x\n' + env + '\n';
	test.each(Object.entries({
		'comments in an alt': (n: number) => over + '![' + '<!-- '.repeat(n) + '](x.png)\n',
		'processing instructions in an alt': (n: number) => over + '![' + '<?x '.repeat(n) + '](x.png)\n',
		'CDATA sections in an alt': (n: number) => over + '![' + '<![CDATA[ '.repeat(n) + '](x.png)\n',
		'images of comments': (n: number) => over + '![<!-- a](x.png) <!-- '.repeat(n) + '\n',
		'brackets': (n: number) => over + '[ '.repeat(n) + '\n',
		'image openers': (n: number) => over + '![ '.repeat(n) + '\n',
		'links without their ends': (n: number) => over + '[a]( '.repeat(n) + '\n',
		'emphasis': (n: number) => over + '*a _b **c '.repeat(n) + '\n',
		'fences': (n: number) => over + ('a ' + D + ' ').repeat(n) + '\n',
		'lines of fences': (n: number) => over + (D + ' a\n').repeat(n),
		'dollar signs after a long tag': (n: number) => over + '<span title="' + 'x'.repeat(8 * n) + '">' + ' $'.repeat(n) + '\n',
	}))('reads many %s after an environment its paragraph\'s read wraps in linear time', (_name, make) => {
		linear(make);
	}, 120000);
});

describe('a bare environment in a quote, an alert or a list item', () => {
	const D = '$' + '$';
	// Main found a bare environment only at a line's start, after up to
	// three spaces, so one after a quote's marker, or four spaces in or more
	// in a list item, went to Word as text, as import kept it. Export reads
	// the container's paragraph past its prefixes, so the fences go on the
	// lines of the \begin{...} and the \end{...}, inside it
	const contained: Array<[string, string, string, string]> = [
		['in a quote after its text', '> quote\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n',
			'> quote\n> ' + D + '\\begin{equation}\n> x = 1\n> \\end{equation}' + D + '\n', '> quote\n> ' + D + '\n> x = 1\n> ' + D + '\n'],
		['alone in a quote', '> \\begin{equation}\n> x = 1\n> \\end{equation}\n',
			'> ' + D + '\\begin{equation}\n> x = 1\n> \\end{equation}' + D + '\n', '> ' + D + '\n> x = 1\n> ' + D + '\n'],
		['in an alert', '> [!NOTE]\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n',
			'> [!NOTE]\n> ' + D + '\\begin{equation}\n> x = 1\n> \\end{equation}' + D + '\n', '> [!NOTE]\n> ' + D + '\n> x = 1\n> ' + D + '\n'],
		['in a quote in a quote', '> > \\begin{equation}\n> > x = 1\n> > \\end{equation}\n',
			'> > ' + D + '\\begin{equation}\n> > x = 1\n> > \\end{equation}' + D + '\n', '> > ' + D + '\n> > x = 1\n> > ' + D + '\n'],
		['in a quote on a list item\'s marker line', '- > \\begin{equation}\n  > x = 1\n  > \\end{equation}\n',
			'- > ' + D + '\\begin{equation}\n  > x = 1\n  > \\end{equation}' + D + '\n', '- \n  > ' + D + '\n  > x = 1\n  > ' + D + '\n'],
		['on a list item\'s marker line', '- \\begin{equation}\n  x = 1\n  \\end{equation}\n',
			'- ' + D + '\\begin{equation}\n  x = 1\n  \\end{equation}' + D + '\n', '- ' + D + '\n  x = 1\n  ' + D + '\n'],
		['on an ordered item\'s marker line', '1. \\begin{equation}\n   x = 1\n   \\end{equation}\n',
			'1. ' + D + '\\begin{equation}\n   x = 1\n   \\end{equation}' + D + '\n', '1. ' + D + '\n   x = 1\n   ' + D + '\n'],
		['in a nested item', '- a\n  - b\n    \\begin{equation}\n    x = 1\n    \\end{equation}\n',
			'- a\n  - b\n    ' + D + '\\begin{equation}\n    x = 1\n    \\end{equation}' + D + '\n', '- a\n  - b\n    ' + D + '\n    x = 1\n    ' + D + '\n'],
		['after a wide marker', '10. a\n\n    \\begin{equation}\n    x = 1\n    \\end{equation}\n',
			'10. a\n\n    ' + D + '\\begin{equation}\n    x = 1\n    \\end{equation}' + D + '\n', '10. a\n\n    ' + D + '\n    x = 1\n    ' + D + '\n'],
		['in a list item in a quote', '> - a\n>   \\begin{equation}\n>   x = 1\n>   \\end{equation}\n',
			'> - a\n>   ' + D + '\\begin{equation}\n>   x = 1\n>   \\end{equation}' + D + '\n', '> a\n> ' + D + '\n> x = 1\n> ' + D + '\n'],
		['in a quote after a fence in a code span', '> Use `' + D + '` here.\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n',
			'> Use `' + D + '` here.\n> ' + D + '\\begin{equation}\n> x = 1\n> \\end{equation}' + D + '\n', '> Use `' + D + '` here.\n> ' + D + '\n> x = 1\n> ' + D + '\n'],
	];
	const word = async (md: string) => {
		const { docx } = await convertMdToDocx(md);
		const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
		return {
			docx,
			text: [...xml.replace(/<m:oMath>[\s\S]*?<\/m:oMath>/g, '').matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map(m => m[1]).join(''),
			equations: [...xml.matchAll(/<m:oMath>([\s\S]*?)<\/m:oMath>/g)].map(m => [...m[1].matchAll(/<m:t[^>]*>([^<]*)<\/m:t>/g)].map(t => t[1]).join('')),
		};
	};
	// VS Code's preview, with its math extension's rules (see
	// preview-math-read.ts) and the preview's plugin, which runs the wrapper
	const preview = (md: string) => {
		const it = new MarkdownIt({ html: true });
		vscodeMath(it);
		it.use(manuscriptMarkdownPlugin);
		const maths: string[] = [];
		const texts: string[] = [];
		const visit = (tokens: ReturnType<MarkdownIt['parse']>) => {
			for (const token of tokens) {
				if (token.type.startsWith('math')) maths.push(token.content);
				else if (token.type === 'text' || token.type === 'code_block') texts.push(token.content);
				if (token.children) visit(token.children);
			}
		};
		visit(it.parse(md, {}));
		return { maths, texts: texts.join('') };
	};

	test.each(contained)('wraps a bare environment %s in fences inside it', (_name, md, wrapped) => {
		expect(wrapBareLatexEnvironments(md)).toBe(wrapped);
		// The orientation scan reads the text with the wraps too
		expect(wrapBareLatexEnvironmentsWithLines(md).output).toBe(wrapped);
	});

	test.each(contained)('exports a bare environment %s as an equation, which import writes back as display math in it, and the preview shows', async (_name, md, _wrapped, imported) => {
		const out = await word(md);
		expect(out.equations).toHaveLength(1);
		expect(out.equations[0].replace(/\s/g, '')).toBe('x=1');
		expect(out.text).not.toContain('begin{equation}');
		const once = (await convertDocx(out.docx)).markdown;
		expect(once).toBe(imported);
		expect((await convertDocx((await convertMdToDocx(once)).docx)).markdown).toBe(once);
		const shown = preview(md);
		expect(shown.maths).toHaveLength(1);
		expect(shown.maths[0]).toContain('x = 1');
		expect(shown.texts).not.toContain('begin{equation}');
	});

	// Where the container's shape is uncertain, or a rule of export's that
	// the paragraph's read doesn't have comes before the environment, main's
	// decision holds, and the environment stays as written
	test.each([
		['in a quote\'s indented code block', '>     \\begin{equation}\n>     x = 1\n>     \\end{equation}\n'],
		['in a list item\'s indented code block', '- a\n\n      \\begin{equation}\n      x = 1\n      \\end{equation}\n'],
		['in a fenced code block in a quote', '> ```\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n> ```\n'],
		['in a comment in a quote', '> <!--\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n> -->\n'],
		['with a lazy line in its quote', '> \\begin{equation}\nx = 1\n> \\end{equation}\n'],
		['with a lazy line in its item', '- a\n  - b\n    \\begin{equation}\nx = 1\n    \\end{equation}\n'],
		['in a quote in a list item in a quote', '> - > \\begin{equation}\n>   > x = 1\n>   > \\end{equation}\n'],
		['over its quote\'s end', '> \\begin{equation}\n> x = 1\n\n\\end{equation}\n'],
		['with a blank line in its quote', '> \\begin{equation}\n> x = 1\n>\n> \\end{equation}\n'],
		['in display math in a quote', '> ' + D + '\n> \\begin{aligned}\n> a &= b\n> \\end{aligned}\n> ' + D + '\n'],
		['in a quote between two fences of text', 'A ' + D + ' sign.\n\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n\nB ' + D + ' sign.\n'],
		['after a link in its quote', '> See [a](u)\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n'],
		['after CriticMarkup in its quote', '> {++a++}\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n'],
		['four spaces past its item\'s text', '- a\n      \\begin{equation}\n      x = 1\n      \\end{equation}\n'],
		['with a tab in its quote\'s prefix', '>\t\\begin{equation}\n>\tx = 1\n>\t\\end{equation}\n'],
		// A paragraph's environments are wrapped together or not at all: the
		// dollar signs in these two, one of which a code span's zone holds,
		// from the backtick to the one after the blank line, paired, and with
		// the first one wrapped, Word got it and the second as text
		['in a quote\'s paragraph with another that a code span\'s zone holds', '> P\n> \\begin{equation}\n> x = 1 % $\n> \\end{equation}\n> `\n> \\begin{equation}\n> y = 2 % $\n> \\end{equation}\n>\n> A ` b.\n'],
		['in a quote\'s paragraph with a \\begin with no end', '> P\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n> \\begin{equation}\n> y\n'],
		// Whose empty equation import wrote as a line of the item's indent
		// alone, which the next trip dropped
		['with nothing in it after a wide marker', '10. a\n\n    \\begin{equation}\n    \\end{equation}\n    - item\n'],
	])('leaves a bare environment %s as main leaves it', (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
	});

	// VS Code's preview reads display math from a fence at a line's start to
	// the next line with a fence, and drops the rest of that line, and reads
	// a fence after the opening one on its line as closing it only at the
	// line's end. So prose after a wrap's \end{...}, which Word keeps, went
	// from the preview, and the equation lost its \end{...}. Prose before a
	// \begin{...} on its line makes it no environment at a line's start
	const prose: Array<[string, string]> = [
		['after its \\end{...} in a quote', '> \\begin{equation}\n> x = 1\n> \\end{equation} important prose\n'],
		['after its \\end{...} in an alert', '> [!NOTE]\n> \\begin{equation}\n> x = 1\n> \\end{equation} important prose\n'],
		['after its \\end{...} in a nested item', '- a\n  - b\n    \\begin{equation}\n    x = 1\n    \\end{equation} important prose\n'],
		['after its \\end{...} on its one line in a quote', '> \\begin{equation}x = 1\\end{equation} important prose\n'],
		['after the \\end{...} of the second environment in its quote\'s paragraph', '> \\begin{equation}\n> x = 1\n> \\end{equation}\n> \\begin{equation}\n> y = 2\n> \\end{equation} important prose\n'],
		['before its \\begin{...} in a quote', '> important prose \\begin{equation}\n> x = 1\n> \\end{equation}\n'],
		['before its \\begin{...} in an alert', '> [!NOTE]\n> important prose \\begin{equation}\n> x = 1\n> \\end{equation}\n'],
		['before its \\begin{...} in a nested item', '- a\n  - b\n    important prose \\begin{equation}\n    x = 1\n    \\end{equation}\n'],
	];
	test.each(prose)('leaves a bare environment with prose %s as main leaves it, which the preview shows', (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		const shown = preview(md);
		expect(shown.maths).toHaveLength(0);
		expect(shown.texts).toContain('important prose');
	});

	// And the preview's display math ends its paragraph there, so the next
	// line starts a block, as a paragraph's line doesn't: a lone tag's HTML
	// block, a definition, a list from 2 or an empty item, or a code block
	// four spaces in, where Word and main's preview read on in the paragraph
	const next: Array<[string, string]> = [
		['a lone tag in a quote', '> \\begin{equation}\n> x = 1\n> \\end{equation}\n> <b>\n> important prose\n'],
		['a definition in an alert', '> [!NOTE]\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n> [important]: prose\n'],
		['an item numbered 2 in a nested item', '- a\n  - b\n    \\begin{equation}\n    x = 1\n    \\end{equation}\n    2. important prose\n'],
		['an empty item in a quote', '> \\begin{equation}\n> x = 1\n> \\end{equation}\n> +\n> important prose\n'],
		['a line four spaces in in a quote', '> \\begin{equation}\n> x = 1\n> \\end{equation}\n>     important prose\n'],
	];
	test.each(next)('leaves a bare environment with %s on the line after its \\end{...} as main leaves it, which the preview shows', (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		const shown = preview(md);
		expect(shown.maths).toHaveLength(0);
		expect(shown.texts).toContain('important');
	});

	test('wraps a bare environment in a quote with a tag and text on the line after its \\end{...}, which the preview reads on in a paragraph', () => {
		const md = '> \\begin{equation}\n> x = 1\n> \\end{equation}\n> <b>important</b> prose\n';
		expect(wrapBareLatexEnvironments(md)).toBe('> ' + D + '\\begin{equation}\n> x = 1\n> \\end{equation}' + D + '\n> <b>important</b> prose\n');
		const shown = preview(md);
		expect(shown.maths).toEqual(['\\begin{equation}\nx = 1\n\\end{equation}']);
		expect(shown.texts).toContain('important');
	});

	// Export ends a quote before a line without its > (see
	// deLazifyBlockquotesWithLines in block-preprocess.ts) before the wrap,
	// and the preview reads the line on in the quote's paragraph, which
	// leaves it as written. So export wrapped the environment and the
	// preview didn't. Both read the paragraph as written, with its lazy line
	const lazy: Array<[string, string]> = [
		['a quote', '> \\begin{equation}\n> x = 1\n> \\end{equation}\nlazy text\n'],
		['an alert', '> [!NOTE]\n> \\begin{equation}\n> x = 1\n> \\end{equation}\nlazy text\n'],
		['a nested item', '- a\n  - b\n    \\begin{equation}\n    x = 1\n    \\end{equation}\nlazy text\n'],
		['a quote on a list item\'s marker line', '- > \\begin{equation}\n  > x = 1\n  > \\end{equation}\nlazy text\n'],
	];
	test.each(lazy)('leaves a bare environment in %s with a lazy line after its \\end{...} as main leaves it, in export and the preview', async (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		const blocks = preprocessBlocks(md);
		expect(blocks.output).toBe(blocks.deLazified);
		const out = await word(md);
		expect(out.equations).toHaveLength(0);
		expect(out.text).toContain('begin{equation}');
		expect(preview(md).maths).toHaveLength(0);
	});

	test('leaves a bare environment in a quote of a list item, four spaces in, which export ends the quote before, as main leaves it, in export and the preview', async () => {
		// The preview reads the line four spaces in on the item's quote, and
		// export puts a blank line before it, which ends the paragraph inside
		// the environment
		const md = '- > P\n  >\n  > \\begin{align*}\n    > a = b\n  > \\end{align*}\n';
		expect(wrapBareLatexEnvironmentsWithMap(md).output).toBe(md);
		const blocks = preprocessBlocks(md);
		expect(blocks.output).toBe(blocks.deLazified);
		expect((await word(md)).equations).toHaveLength(0);
		expect(preview(md).maths).toHaveLength(0);
	});

	test('leaves a bare environment in a quote in a note as main leaves it, in export and the preview', async () => {
		// Export reads the note on its own, and the preview on the note's
		// indented lines in the document
		const md = 'Text[^n].\n\n[^n]: A note.\n\n    > \\begin{equation}\n    > x = 1\n    > \\end{equation}\n';
		const { docx } = await convertMdToDocx(md);
		const notes = await (await JSZip.loadAsync(docx)).file('word/footnotes.xml')!.async('string');
		expect(notes).not.toContain('<m:oMath>');
		expect(notes).toContain('begin{equation}');
		expect(preview(md).maths).toHaveLength(0);
	});

	test('leaves a bare environment in a quote after a lazy line as main leaves it, in export and the preview', async () => {
		const md = '> P\nlazy\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n';
		const blocks = preprocessBlocks(md);
		expect(blocks.output).toBe(blocks.deLazified);
		expect((await word(md)).equations).toHaveLength(0);
		expect(preview(md).maths).toHaveLength(0);
	});

	// The preview's display math splits the paragraph, so emphasis, strong
	// emphasis or strikethrough from before an environment to after it, which
	// Word keeps, showed as its delimiters, and a line break before it as a
	// backslash. Main's preview showed the formatting, with the environment
	// as text in it. A paragraph with any *, _ or ~ out of its environments
	// stays as written
	const formats = (md: string) => {
		const it = new MarkdownIt({ html: true });
		vscodeMath(it);
		it.use(manuscriptMarkdownPlugin);
		const opens: string[] = [];
		const visit = (tokens: ReturnType<MarkdownIt['parse']>) => {
			for (const token of tokens) {
				if (['em_open', 'strong_open', 's_open'].includes(token.type)) opens.push(token.type);
				if (token.children) visit(token.children);
			}
		};
		visit(it.parse(md, {}));
		return opens;
	};
	const spanning: Array<[string, string, string]> = [
		['emphasis in a quote', '> *before\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n> after*\n', 'em_open'],
		['emphasis of underscores in a quote', '> _before\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n> after_\n', 'em_open'],
		['strong emphasis in an alert', '> [!NOTE]\n> **before\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n> after**\n', 'strong_open'],
		['strikethrough in a nested item', '- a\n  - b\n    ~~before\n    \\begin{equation}\n    x = 1\n    \\end{equation}\n    after~~\n', 's_open'],
		['emphasis in a nested item', '- a\n  - b\n    *before\n    \\begin{equation}\n    x = 1\n    \\end{equation}\n    after*\n', 'em_open'],
		['strikethrough in an alert', '> [!NOTE]\n> ~~before\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n> after~~\n', 's_open'],
	];
	test.each(spanning)('leaves a bare environment in %s over it as main leaves it, which the preview shows in it', (_name, md, open) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		expect(preview(md).maths).toHaveLength(0);
		expect(formats(md)).toEqual([open]);
	});

	test.each([
		['highlight in a quote', '> ==before\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n> after==\n'],
		['a code span in a quote', '> `before\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n> after`\n'],
		['emphasis before it in a quote', '> *a* before\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n'],
		['a line break before it in a quote', '> before\\\n> \\begin{equation}\n> x = 1\n> \\end{equation}\n'],
		['a line break before it in a nested item', '- a\n  - b\n    before\\\n    \\begin{equation}\n    x = 1\n    \\end{equation}\n'],
	])('leaves a bare environment with %s as main leaves it', (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		expect(preview(md).maths).toHaveLength(0);
	});

	test('wraps a bare environment of a starred name with an underscore in it in a quote, whose * and _ are its own', () => {
		const md = '> \\begin{align*}\n> a_1 &= b^*\n> \\end{align*}\n';
		expect(wrapBareLatexEnvironments(md)).toBe('> ' + D + '\\begin{align*}\n> a_1 &= b^*\n> \\end{align*}' + D + '\n');
		expect(preview(md).maths).toEqual(['\\begin{align*}\na_1 &= b^*\n\\end{align*}']);
	});

	// An environment whose equation shows nothing, though its LaTeX holds
	// more than white space: export wrote an empty equation, which import
	// wrote back after a wide marker as a line of the item's indent alone,
	// which the next trip dropped. Export's own conversion says which (see
	// equationShowsText in latex-to-omml.ts)
	const showsNothing: Array<[string, string]> = [
		['a \\label', '\\label{x}'],
		['a \\notag', '\\notag'],
		['a \\nonumber', '\\nonumber'],
		['an empty \\text{}', '\\text{}'],
		['a \\label and a \\notag', '\\label{x}\\notag'],
		['comments', '% a comment\n% another'],
		['a phantom', '\\phantom{x}'],
	];
	const inContainers: Array<[string, (lines: string[]) => string]> = [
		['a quote', lines => lines.map(line => '> ' + line).join('\n') + '\n'],
		['an alert', lines => '> [!NOTE]\n' + lines.map(line => '> ' + line).join('\n') + '\n'],
		['a nested item', lines => '- a\n  - b\n' + lines.map(line => '    ' + line).join('\n') + '\n'],
		['an item after a wide marker', lines => '10. a\n\n' + lines.map(line => '    ' + line).join('\n') + '\n'],
	];
	test.each(showsNothing.flatMap(([body, latex]) => inContainers.map(([where, make]) => [body, where, make(['\\begin{equation}', ...latex.split('\n'), '\\end{equation}'])])))('leaves a bare environment of %s alone in %s as main leaves it, which two round trips keep', async (_body, _where, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		expect(wrapBareLatexEnvironmentsWithMap(md).output).toBe(md);
		expect((await word(md)).equations).toHaveLength(0);
		expect(preview(md).maths).toHaveLength(0);
		const once = (await convertDocx((await convertMdToDocx(md)).docx)).markdown;
		expect(once).toContain('begin{equation}');
		expect((await convertDocx((await convertMdToDocx(once)).docx)).markdown).toBe(once);
	});

	// A dollar sign Word shows as text, which import wrote back unescaped,
	// and which the next trip paired, past the wrap's display math, with
	// one after it, as for display math written so in a quote on main
	test.each([
		['an escaped one before it and inline math after it in a quote', '> Text cost \\$\n> \\begin{equation}\n> x\n> \\end{equation}\n> $\\alpha$ here.\n'],
		['an entity before it and inline math after it in an alert', '> [!NOTE]\n> Text cost &#36;\n> \\begin{equation}\n> x\n> \\end{equation}\n> $\\alpha$ here.\n'],
		['escaped ones before and after it in a nested item', '- a\n  - b\n    Text cost \\$\n    \\begin{equation}\n    x\n    \\end{equation}\n    more \\$ here.\n'],
		['escaped ones before and after it in an item after a wide marker', '10. a\n\n    Text cost \\$\n    \\begin{equation}\n    x\n    \\end{equation}\n    more \\$ here.\n'],
	])('leaves a bare environment with a dollar sign of text, %s, as main leaves it, which two round trips keep', async (_name, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		expect(preview(md).maths.filter(m => m.includes('begin{equation}'))).toHaveLength(0);
		const once = (await convertDocx((await convertMdToDocx(md)).docx)).markdown;
		expect((await convertDocx((await convertMdToDocx(once)).docx)).markdown).toBe(once);
	});

	// An environment that holds another \begin{, as a nested one: the
	// search for its \end{...} took a nested one's of the same name for its
	// own, so the closing fence went in it, the preview got a matrix with no
	// end, and Word the rest of it as text. Main's decision holds for each
	const nested: Array<[string, string[]]> = [
		['a pmatrix in a pmatrix', ['\\begin{pmatrix}', 'a & \\begin{pmatrix}', 'b \\\\ c', '\\end{pmatrix}', '\\end{pmatrix}']],
		['an aligned in an equation', ['\\begin{equation}', '\\begin{aligned}', 'a &= b', '\\end{aligned}', '\\end{equation}']],
		['cases in cases', ['\\begin{cases}', 'a & \\begin{cases} b & c \\end{cases}', '\\end{cases}']],
		['three pmatrix, one in another', ['\\begin{pmatrix}', '\\begin{pmatrix}', '\\begin{pmatrix} a \\end{pmatrix}', '\\end{pmatrix}', '\\end{pmatrix}']],
	];
	test.each(nested.flatMap(([nest, lines]) => inContainers.map(([where, make]) => [nest, where, make(lines)])))('leaves %s in %s as main leaves it, which two round trips keep', async (_nest, _where, md) => {
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		expect(wrapBareLatexEnvironmentsWithMap(md).output).toBe(md);
		expect((await word(md)).equations).toHaveLength(0);
		expect(preview(md).maths).toHaveLength(0);
		const once = (await convertDocx((await convertMdToDocx(md)).docx)).markdown;
		expect((await convertDocx((await convertMdToDocx(once)).docx)).markdown).toBe(once);
	});

	// A citation in an environment that a note leaves as written in its
	// quote or list item, as a note holds no container's environment. The
	// citation pre-scan, which registers a note's citations where its
	// reference is, read the note as the body, wrapped the environment and
	// missed the citation, which the note's own parse writes as a field: a
	// numeric style then showed author-year text for it, and the
	// bibliography left its reference out. A CriticMarkup comment beside it
	// keeps main's decision, and a comment's own text holds no field.
	const bib = '@article{smith2020, author={Smith, John}, title={Alpha}, journal={J}, year={2020}}\n'
		+ '@article{jones2021, author={Jones, Ann}, title={Beta}, journal={J}, year={2021}}';
	const cited = async (md: string, part: string) => {
		const zip = await JSZip.loadAsync((await convertMdToDocx(md, { bibtex: bib })).docx);
		const doc = await zip.file('word/document.xml')!.async('string');
		const note = await zip.file('word/' + part + '.xml')!.async('string');
		const text = (xml: string) => [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map(m => m[1]).join('');
		return { note: text(note), fields: (note.match(/ZOTERO_ITEM/g) ?? []).length, bibliography: text(doc.slice(doc.indexOf('ZOTERO_BIBL'))) };
	};
	const inNotes: Array<[string, string]> = [
		['a quote in a note', '[^n]: A note.\n\n    > \\begin{equation}\n    > x [@jones2021]\n    > \\end{equation}\n'],
		['a quote on a note\'s line', '[^n]: > \\begin{equation}\n    > x [@jones2021]\n    > \\end{equation}\n'],
		['an alert in a note', '[^n]: A note.\n\n    > [!NOTE]\n    > \\begin{equation}\n    > x [@jones2021]\n    > \\end{equation}\n'],
		['a list item in a note', '[^n]: A note.\n\n    - \\begin{equation}\n      x [@jones2021]\n      \\end{equation}\n'],
		['a quote in a note, with a comment', '[^n]: A note.\n\n    > \\begin{equation}\n    > x [@jones2021] {>>a remark<<}\n    > \\end{equation}\n'],
	];
	const styles: Array<[string, string]> = [['vancouver', '(2)'], ['ieee', '[2]'], ['apa', '(Jones, 2021)'], ['chicago-author-date', '(Jones 2021)']];
	test.each(inNotes.flatMap(([where, note]) => styles.flatMap(([style, shown]) => ['footnotes', 'endnotes'].map(notes => [where, style, notes, note, shown]))))('numbers and lists a citation in an environment in %s, which the note leaves as written, with %s in %s', async (_where, style, notes, note, shown) => {
		const md = '---\ncsl: ' + style + '\nnotes: ' + notes + '\n---\n\nBody [@smith2020].[^n]\n\n' + note;
		const out = await cited(md, notes);
		expect(out.fields).toBe(1);
		expect(out.note).toContain('x ' + shown);
		expect(out.bibliography).toContain('Alpha');
		expect(out.bibliography).toContain('Beta');
	});

	test('numbers and lists a citation in an environment in a quote with a comment, which keeps main\'s decision', async () => {
		const md = '---\ncsl: vancouver\n---\n\nBody [@smith2020].\n\n> \\begin{equation}\n> x [@jones2021] {>>a remark<<}\n> \\end{equation}\n';
		const out = await cited(md, 'document');
		expect(out.fields).toBe(2);
		expect(out.note).toContain('x (2)');
		expect(out.bibliography).toContain('Beta');
	});

	test('wraps a bare environment of a phantom and text in a quote, whose equation shows the text', () => {
		const md = '> \\begin{equation}\n> \\phantom{x} y\n> \\end{equation}\n';
		expect(wrapBareLatexEnvironments(md)).toBe('> ' + D + '\\begin{equation}\n> \\phantom{x} y\n> \\end{equation}' + D + '\n');
	});

	test('leaves a bare environment on its one line in a quote, with white space after it, as main leaves it', () => {
		// Whose closing fence, before the white space, the preview read as
		// none, and so the fence in its equation
		const md = '> \\begin{equation}x = 1\\end{equation}  \n';
		expect(wrapBareLatexEnvironments(md)).toBe(md);
		expect(preview(md).maths).toHaveLength(0);
	});

	test('wraps a bare environment in a quote with white space after its \\end{...}, which the preview shows whole', () => {
		const md = '> \\begin{equation}\n> x = 1\n> \\end{equation}   \n';
		expect(wrapBareLatexEnvironments(md)).toBe('> ' + D + '\\begin{equation}\n> x = 1\n> \\end{equation}' + D + '   \n');
		expect(preview(md).maths).toEqual(['\\begin{equation}\nx = 1\n\\end{equation}']);
	});

	test('wraps an environment in a list item two spaces in, which main finds, as main wraps it', () => {
		const md = '- a\n  \\begin{equation}\n  x = 1\n  \\end{equation}\n';
		expect(wrapBareLatexEnvironments(md)).toBe('- a\n  ' + D + '\\begin{equation}\n  x = 1\n  \\end{equation}' + D + '\n');
	});

	test('leaves the indented code block of a quote as code in Word', async () => {
		const md = '>     \\begin{equation}\n>     x = 1\n>     \\end{equation}\n';
		const out = await word(md);
		expect(out.equations).toHaveLength(0);
		expect(out.text).toContain('begin{equation}');
	});
});

describe('bare environments in quotes, alerts and list items in time linear in the text', () => {
	// Each paragraph of a container is read on its own, once with its wraps,
	// and its environments' ends are searched for once for all of them (see
	// decideContainers), through the wrapper, the orientation scan the
	// language server runs after each edit, and the preview's wrapper, in
	// many containers and in one paragraph of many environments
	const D = '$' + '$';
	const env = '\\begin{equation}\nx\n\\end{equation}';
	const each = (first: string, rest: string, blank: string) => (md: string) =>
		md.split('\n').map((line, i) => (line === '' ? blank : (i === 0 ? first : rest) + line)).join('\n');
	const containers: Array<[string, (md: string) => string]> = [
		['a quote', each('> ', '> ', '>')],
		['an alert', md => '> [!NOTE]\n' + each('> ', '> ', '>')(md)],
		['a nested item', md => '- a\n  - b\n' + each('    ', '    ', '')(md)],
		['an item after a wide marker', md => '10. a\n\n' + each('    ', '    ', '')(md)],
		['a quote on a list item\'s marker line', each('- > ', '  > ', '  >')],
		['a list item in a quote', each('> - ', '>   ', '>')],
	];
	const shapes: Array<[string, string]> = [
		['an environment', env],
		['text and an environment', 'Some text.\n' + env],
		['a fence in a code span and an environment', 'Use `' + D + '` here.\n' + env],
		['inline equations and an environment', 'Both $a$ and $b$.\n' + env],
		['a \\begin with no end', '\\begin{equation}\nx'],
		['a link and an environment', 'See [a](u)\n' + env],
		['an environment with prose after its end', env + ' and prose'],
		['an environment with a [ on the line after it', env + '\n[a b'],
		['emphasis over an environment', '*a\n' + env + '\nb*'],
		['an environment whose equation shows nothing', '\\begin{equation}\n\\label{x}\\notag % c\n\\end{equation}'],
		['a dollar sign of text and an environment', 'Cost \\$5 and &#36;6.\n' + env],
		['an environment in an environment', '\\begin{pmatrix}\na & \\begin{pmatrix} b \\end{pmatrix}\n\\end{pmatrix}'],
	];
	const works: Array<(text: string) => unknown> = [wrapBareLatexEnvironmentsWithLines, scanOrientationDirectives, text => wrapBareLatexEnvironmentsWithMap(text)];
	const linear = (make: (n: number) => string, through: Array<(text: string) => unknown>) => {
		for (const work of through) {
			const time = (n: number) => {
				let fastest = Infinity;
				for (let k = 0; k < 2; k++) {
					const text = make(n);
					fastest = Math.min(fastest, fastestRun(() => work(text), 1));
				}
				return fastest;
			};
			expect(growthOverSixteenfold(time, 1000)).toBeLessThan(GROWTH_LIMIT);
		}
	};
	const rows = containers.flatMap(([where, contain]) => shapes.map(([what, shape]) => [what, where, contain, shape] as const));

	test.each(rows)('reads many of %s in %s in linear time', (_what, _where, contain, shape) => {
		// In a container each, and in one container's paragraph
		const one = contain(shape) + '\n\n';
		linear(n => one.repeat(n), works);
		linear(n => contain((shape + '\n').repeat(n)) + '\n', works.slice(0, 1));
	}, 120000);

	test.each([
		['at a lazy line after it', '> ' + env.replace(/\n/g, '\n> ') + '\nlazy\n\n'],
		['at a lazy line before it', '> P\nlazy\n> ' + env.replace(/\n/g, '\n> ') + '\n\n'],
		['in it, at a line four spaces into its item', '- > P\n  >\n  > \\begin{equation}\n    > x\n  > \\end{equation}\n\n'],
	])('reads many quotes of an environment that export ends %s in linear time', (_where, one) => {
		// Whose paragraphs export reads before it ends the quotes, as the
		// orientation scan does (see preprocessBlocks)
		linear(n => one.repeat(n), works.concat([text => preprocessBlocks(text)]));
	}, 120000);
});
