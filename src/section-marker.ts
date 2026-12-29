// The comments a section's text goes to Word between (see
// markdown-embed-import.ts), each with an ID of the section's own
export const UUID = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
/** The comment before a section's text, and the one after it */
export const SECTION_MARKER = new RegExp('^<!-- /?mm-section-' + UUID + ' -->$');
