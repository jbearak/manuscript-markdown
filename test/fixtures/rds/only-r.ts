import type { EmbedResolver } from '../../../src/embed-preprocess';
import { isRds } from '../../../src/rds-values';

/** `resolver` with every .rds file one that's too large to read here, so R
 *  is asked for it */
export const onlyR = <T extends Pick<EmbedResolver, 'readFile'>>(resolver: T): T => ({
  ...resolver,
  readFile: (path: string, maxBytes?: number, target?: string) => {
    if (isRds(path)) throw Object.assign(new Error('too large'), { code: 'EFBIG' });
    return resolver.readFile(path, maxBytes, target);
  },
});
