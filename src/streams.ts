import { createReadStream } from 'node:fs';
import * as zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';

// Limit a single record, not the file. Preserve UTF-8 sequences split over
// chunks. Sniffers may stop after the first line, including on compressed input.
export async function* lines(path: string, max = 16 * 1024 * 1024): AsyncGenerator<string | null> {
  const decoder = path.endsWith('.zst') ? zlib.createZstdDecompress() :
    path.endsWith('.gz') ? zlib.createGunzip() : null;
  const source = createReadStream(path);
  const stream = (decoder ?? source).setEncoding('utf8');
  const pumping = decoder ? pipeline(source, decoder) : null;
  pumping?.catch(() => {}); // rethrown by the iterator or await below
  let rest = '', skip = false;
  try {
    for await (const chunk of stream) {
      const pieces = (chunk as string).split('\n');
      for (const [i, piece] of pieces.entries()) {
        if (rest.length + piece.length > max) skip = true;
        if (!skip) rest += piece;
        if (i !== pieces.length - 1) {
          yield skip ? null : rest.trim();
          skip = false;
          rest = '';
        }
      }
    }
    await pumping;
    if (rest || skip) yield skip ? null : rest.trim();
  } finally {
    source.destroy();
    decoder?.destroy();
  }
}
