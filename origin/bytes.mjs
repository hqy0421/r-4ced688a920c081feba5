import { integer } from './text.mjs';

function utf8Length(codePoint) {
  if (codePoint < 0x80) {
    return 1;
  }
  if (codePoint < 0x800) {
    return 2;
  }
  if (codePoint < 0x10000) {
    return 3;
  }
  return 4;
}

/**
 * UTF-8 byte index for a document whose coordinates elsewhere are UTF-16
 * code units (the workbench counts columns in UTF-16). Every byte offset is
 * either a code-point boundary or it cuts through a multibyte character.
 * The latter is rejected instead of being silently snapped.
 */
export class ByteGrid {
  constructor(text, name = 'document') {
    if (typeof text !== 'string') {
      throw new TypeError(name + ' must contain text');
    }
    this.name = name;
    this.text = text;
    this.total = 0;
    // Byte offset of each code-point start -> UTF-16 unit offset of that start.
    this.boundaryUnits = new Map();
    // UTF-16 unit offset of each code-point start -> its UTF-8 byte offset.
    this.unitBytes = new Map();
    this.boundaryUnits.set(0, 0);
    this.unitBytes.set(0, 0);
    let unit = 0;
    let byte = 0;
    for (let index = 0; index < text.length; ) {
      const codePoint = text.codePointAt(index);
      const unitLength = codePoint > 0xffff ? 2 : 1;
      byte += utf8Length(codePoint);
      unit += unitLength;
      index += unitLength;
      this.total = byte;
      this.boundaryUnits.set(byte, unit);
      this.unitBytes.set(unit, byte);
    }
    if (unit !== text.length) {
      throw new Error(name + ' UTF-8 index construction did not cover the text');
    }
    this.boundaries = [...this.boundaryUnits.keys()].sort((left, right) => left - right);
  }

  assertBoundary(offset, label = 'byte offset') {
    integer(offset, label);
    if (offset > this.total) {
      throw new RangeError(
        label + '=' + offset + ' 超出 ' + this.name + ' 的 UTF-8 字节长度 ' + this.total,
      );
    }
    if (this.boundaryUnits.has(offset)) {
      return;
    }
    let low = 0;
    let high = this.boundaries.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.boundaries[middle] <= offset) {
        low = middle;
      } else {
        high = middle;
      }
    }
    const charStart = this.boundaries[low];
    const charEnd = this.boundaries[low + 1] ?? this.total;
    const unitStart = this.boundaryUnits.get(charStart);
    const character = String.fromCodePoint(this.text.codePointAt(unitStart));
    const error = new RangeError(
      label + '=' + offset + ' 切进了 UTF-8 字符「' + character + '」的半个字符'
        + '（该字符占字节 ' + charStart + '–' + charEnd + '）；字节选区边界必须对齐字符起点',
    );
    error.code = 'byte-half-character';
    error.byteOffset = offset;
    error.charStart = charStart;
    error.charEnd = charEnd;
    error.character = character;
    throw error;
  }

  unitAtByte(offset) {
    this.assertBoundary(offset);
    return this.boundaryUnits.get(offset);
  }

  byteAtUnit(unit) {
    integer(unit, 'UTF-16 offset');
    if (this.unitBytes.has(unit)) {
      return this.unitBytes.get(unit);
    }
    throw new RangeError(this.name + ' 的 UTF-16 单元 ' + unit + ' 落在代理对中间，不能换算为字节边界');
  }

  interval(startBytes, endBytes) {
    this.assertBoundary(startBytes, '起始字节');
    this.assertBoundary(endBytes, '结束字节');
    if (endBytes <= startBytes) {
      throw new RangeError('字节选区须左闭右开，且结束字节在起始字节之后');
    }
    const startUnit = this.boundaryUnits.get(startBytes);
    const endUnit = this.boundaryUnits.get(endBytes);
    return {
      startByte: startBytes,
      endByte: endBytes,
      startUnit,
      endUnit,
      byteLength: endBytes - startBytes,
      unitLength: endUnit - startUnit,
    };
  }
}

export function readBytePair(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('byte range needs a start and end');
  }
  return [
    integer(value.start, 'start byte', 0),
    integer(value.end, 'end byte', 0),
  ];
}

/**
 * Accept the several spellings the workbench and tooling may use for a byte
 * range, returning the canonical { start, end } pair.
 */
export function normalizeByteRange(raw) {
  if (raw == null) {
    return null;
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    if (raw.bytes && typeof raw.bytes === 'object' && !Array.isArray(raw.bytes)) {
      return { start: raw.bytes.start, end: raw.bytes.end };
    }
    if (Array.isArray(raw.bytes) && raw.bytes.length === 2) {
      return { start: raw.bytes[0], end: raw.bytes[1] };
    }
    if (Number.isSafeInteger(raw.startByte)) {
      return { start: raw.startByte, end: raw.endByte };
    }
    if (Number.isSafeInteger(raw.byteStart)) {
      return { start: raw.byteStart, end: raw.byteEnd };
    }
    if (raw.start !== undefined && raw.end !== undefined
        && (Number.isSafeInteger(raw.start) || Number.isSafeInteger(raw.end))) {
      return { start: raw.start, end: raw.end };
    }
  }
  if (Array.isArray(raw) && raw.length === 2) {
    return { start: raw[0], end: raw[1] };
  }
  return null;
}
