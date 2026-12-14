export const markdownLanguageIds: readonly string[] = ['markdown', 'python-markdown'];

export function isMarkdownLanguageId(languageId: string | undefined): boolean {
	return languageId !== undefined && markdownLanguageIds.includes(languageId);
}
