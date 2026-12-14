/** A cache of at most `maxSize` entries, and, where `weigh` gives each a
 *  weight, at most `maxWeight` in all, that drops the least recently used
 *  first: one entry heavier than `maxWeight` too */
export class LruCache<K, V> {
	private map = new Map<K, V>();
	private weight = 0;
	constructor(private maxSize: number, private weigh?: (value: V) => number, private maxWeight = Infinity) {}

	get size(): number {
		return this.map.size;
	}

	/** The entries' weight in all */
	get totalWeight(): number {
		return this.weight;
	}

	get(key: K): V | undefined {
		const v = this.map.get(key);
		if (v !== undefined) {
			this.map.delete(key);
			this.map.set(key, v);
		}
		return v;
	}

	set(key: K, value: V): void {
		this.delete(key);
		this.map.set(key, value);
		this.weight += this.weigh?.(value) ?? 0;
		while (this.map.size > this.maxSize || this.weight > this.maxWeight) {
			const first = this.map.keys().next();
			if (first.done) break;
			this.delete(first.value);
		}
	}

	delete(key: K): void {
		const v = this.map.get(key);
		if (v === undefined && !this.map.has(key)) return;
		this.map.delete(key);
		this.weight -= this.weigh?.(v as V) ?? 0;
	}

	clear(): void {
		this.map.clear();
		this.weight = 0;
	}
}
