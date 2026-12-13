// A single opening quote isn't also a closing quote. Keep a complete
// pair and any spaces after it outside the replacement, as export trims
// spaces before reading the quotes.
export function valueBounds(text: string, start: number, end: number): {
	valueStart: number;
	valueEnd: number;
	valueQuote?: '"' | "'";
} {
	const raw = text.slice(start, end);
	const valueStart = start + raw.length - raw.trimStart().length;
	const quote = text[valueStart];
	if (quote === '"' || quote === "'") {
		const close = start + raw.trimEnd().length - 1;
		if (close > valueStart && text[close] === quote) {
			return { valueStart: valueStart + 1, valueEnd: close, valueQuote: quote };
		}
	}
	return { valueStart, valueEnd: end };
}
