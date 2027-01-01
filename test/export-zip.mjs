import { crc32, deflateRawSync } from 'node:zlib';

// Small synthetic ZIP32/DEFLATE fixtures, including a central directory.
// The benchmark yields members one at a time and retains compressed bytes only.
export function fixtureZip(entries) {
  const members = [], directory = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const path = Buffer.from(name);
    const raw = Buffer.from(value);
    const compressed = deflateRawSync(raw, { level: 1 });
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc32(raw), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(path.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    members.push(header, path, compressed);
    directory.push(central, path);
    offset += header.length + path.length + compressed.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...members, index, end]);
}
