import { readFileSync } from 'node:fs';

/** The size and colour type of a PNG file, from its header (colour type 2 is RGB, 6 is RGBA). */
export function readPng(path: string): { width: number; height: number; colorType: number } {
  const file = readFileSync(path);
  if (file.toString('latin1', 1, 4) !== 'PNG') throw new Error(`${path} is not a PNG file`);
  return { width: file.readUInt32BE(16), height: file.readUInt32BE(20), colorType: file[25]! };
}

/** The sizes in an ICO file's directory (`16` for 16 by 16). */
export function readIcoSizes(path: string): number[] {
  const file = readFileSync(path);
  const count = file.readUInt16LE(4);
  return Array.from({ length: count }, (_, index) => file[6 + index * 16]! || 256);
}
