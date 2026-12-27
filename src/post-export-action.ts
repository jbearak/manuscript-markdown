export type PostExportAction =
	| { label: 'Open in Word' | 'Open PDF' | 'Open in Browser'; kind: 'openExternal' }
	| { label: 'Show in Explorer'; kind: 'revealInExplorer' }
	| { label: 'Copy Path'; kind: 'copyPath' };

export function getPostExportAction(
	remoteName: string | undefined,
	isInsideWorkspace: boolean,
	format: 'docx' | 'pdf' | 'html' = 'docx'
): PostExportAction {
	if (remoteName === undefined) {
		return { label: format === 'pdf' ? 'Open PDF' : format === 'html' ? 'Open in Browser' : 'Open in Word', kind: 'openExternal' };
	}
	return isInsideWorkspace
		? { label: 'Show in Explorer', kind: 'revealInExplorer' }
		: { label: 'Copy Path', kind: 'copyPath' };
}
