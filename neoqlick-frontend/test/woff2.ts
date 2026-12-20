import { readFileSync } from 'node:fs';
import { brotliDecompressSync, inflateSync } from 'node:zlib';

/** The tags a WOFF2 table directory abbreviates with an index (the first 63 of the format). */
const KNOWN_TAGS = [
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca',
  'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea',
  'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL',
  'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar',
  'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat',
  'Gloc', 'Feat', 'Sill',
]; // prettier-ignore

/** What a test needs to know about a WOFF2 font file: its code points and its weight axis. */
export type FontInfo = {
  /** Every code point the font draws. */
  codePoints: Set<number>;
  /** The weight axis of a variable font (`fvar`), if it has one. */
  weight: { min: number; default: number; max: number } | null;
  /** The entries of the `name` table (family, copyright, licence…), as text. */
  names: { id: number; text: string }[];
};

/** The records of a `name` table. */
function parseNames(name: Buffer | null): FontInfo['names'] {
  if (!name) return [];
  const count = name.readUInt16BE(2);
  const strings = name.readUInt16BE(4);
  const out: FontInfo['names'] = [];
  for (let i = 0; i < count; i += 1) {
    const record = 6 + i * 12;
    const platform = name.readUInt16BE(record);
    const id = name.readUInt16BE(record + 6);
    const length = name.readUInt16BE(record + 8);
    const at = strings + name.readUInt16BE(record + 10);
    const raw = name.subarray(at, at + length);
    const text =
      platform === 1 ? raw.toString('latin1') : Buffer.from(raw).swap16().toString('utf16le');
    out.push({ id, text });
  }
  return out;
}

/** The `name` table of a WOFF (version 1) file, such as the share image's fonts. */
export function readWoffNames(path: string): FontInfo['names'] {
  const file = readFileSync(path);
  if (file.toString('latin1', 0, 4) !== 'wOFF') throw new Error(`${path} is not a WOFF file`);
  const count = file.readUInt16BE(12);
  for (let i = 0; i < count; i += 1) {
    const entry = 44 + i * 20;
    if (file.toString('latin1', entry, entry + 4) !== 'name') continue;
    const offset = file.readUInt32BE(entry + 4);
    const compressed = file.readUInt32BE(entry + 8);
    const original = file.readUInt32BE(entry + 12);
    const bytes = file.subarray(offset, offset + compressed);
    return parseNames(compressed < original ? inflateSync(bytes) : bytes);
  }
  return [];
}

/** Reads a WOFF2 file without a font library: only the `cmap` and `fvar` tables are parsed. */
export function readWoff2(path: string): FontInfo {
  const file = readFileSync(path);
  if (file.toString('latin1', 0, 4) !== 'wOF2') throw new Error(`${path} is not a WOFF2 file`);
  const tableCount = file.readUInt16BE(12);
  const compressedSize = file.readUInt32BE(20);

  let at = 48;
  const base128 = (): number => {
    let value = 0;
    for (let i = 0; i < 5; i += 1) {
      const byte = file[at++]!;
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
    throw new Error('bad UIntBase128');
  };

  const tables: { tag: string; start: number; length: number }[] = [];
  let offset = 0;
  for (let i = 0; i < tableCount; i += 1) {
    const flags = file[at++]!;
    const index = flags & 0x3f;
    let tag: string;
    if (index === 63) {
      tag = file.toString('latin1', at, at + 4);
      at += 4;
    } else {
      tag = KNOWN_TAGS[index]!;
    }
    const transform = flags >> 6;
    const original = base128();
    // glyf and loca are transformed unless the version is 3; every other table, unless it is not 0.
    const transformed = tag === 'glyf' || tag === 'loca' ? transform !== 3 : transform !== 0;
    const length = transformed ? base128() : original;
    tables.push({ tag, start: offset, length });
    offset += length;
  }

  const data = brotliDecompressSync(file.subarray(at, at + compressedSize));
  const table = (tag: string) => {
    const found = tables.find((entry) => entry.tag === tag);
    return found ? data.subarray(found.start, found.start + found.length) : null;
  };

  const codePoints = new Set<number>();
  const cmap = table('cmap');
  if (cmap) {
    const records = cmap.readUInt16BE(2);
    for (let i = 0; i < records; i += 1) {
      const sub = cmap.readUInt32BE(4 + i * 8 + 4);
      const format = cmap.readUInt16BE(sub);
      if (format === 4) {
        const segments = cmap.readUInt16BE(sub + 6) / 2;
        const ends = sub + 14;
        const starts = ends + segments * 2 + 2;
        const deltas = starts + segments * 2;
        const ranges = deltas + segments * 2;
        for (let s = 0; s < segments; s += 1) {
          const end = cmap.readUInt16BE(ends + s * 2);
          const start = cmap.readUInt16BE(starts + s * 2);
          const delta = cmap.readInt16BE(deltas + s * 2);
          const range = cmap.readUInt16BE(ranges + s * 2);
          for (let code = start; code <= end && code !== 0xffff; code += 1) {
            let glyph: number;
            if (range === 0) {
              glyph = (code + delta) & 0xffff;
            } else {
              const slot = ranges + s * 2 + range + (code - start) * 2;
              glyph = cmap.readUInt16BE(slot);
              if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
            }
            if (glyph !== 0) codePoints.add(code);
          }
        }
      } else if (format === 12) {
        const groups = cmap.readUInt32BE(sub + 12);
        for (let g = 0; g < groups; g += 1) {
          const start = cmap.readUInt32BE(sub + 16 + g * 12);
          const end = cmap.readUInt32BE(sub + 16 + g * 12 + 4);
          for (let code = start; code <= end; code += 1) codePoints.add(code);
        }
      }
    }
  }

  let weight: FontInfo['weight'] = null;
  const fvar = table('fvar');
  if (fvar) {
    const axesAt = fvar.readUInt16BE(4);
    const axes = fvar.readUInt16BE(8);
    const size = fvar.readUInt16BE(10);
    for (let i = 0; i < axes; i += 1) {
      const axis = axesAt + i * size;
      if (fvar.toString('latin1', axis, axis + 4) === 'wght') {
        weight = {
          min: fvar.readInt32BE(axis + 4) / 65536,
          default: fvar.readInt32BE(axis + 8) / 65536,
          max: fvar.readInt32BE(axis + 12) / 65536,
        };
      }
    }
  }
  return { codePoints, weight, names: parseNames(table('name')) };
}
