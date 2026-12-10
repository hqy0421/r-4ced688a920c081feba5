function integerField(input) {
  const value = input.valueAsNumber;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error('行、列从 1 起算');
  }
  return value - 1;
}

function byteField(input, label) {
  const value = input.valueAsNumber;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(label + '须为从 0 起算的非负 UTF-8 字节偏移');
  }
  return value;
}

function utf8Length(codePoint) {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  if (codePoint < 0x10000) return 3;
  return 4;
}

/**
 * Browser-side mirror of origin/bytes.mjs: the textarea and line/column
 * fields use UTF-16 units while editor byte ranges use UTF-8 offsets.
 */
function buildByteMap(text) {
  const boundaryUnits = new Map([[0, 0]]);
  const unitBytes = new Map([[0, 0]]);
  const boundaries = [0];
  let unit = 0;
  let byte = 0;
  for (let index = 0; index < text.length; ) {
    const codePoint = text.codePointAt(index);
    const unitLength = codePoint > 0xffff ? 2 : 1;
    byte += utf8Length(codePoint);
    unit += unitLength;
    index += unitLength;
    boundaryUnits.set(byte, unit);
    unitBytes.set(unit, byte);
    boundaries.push(byte);
  }
  return { boundaryUnits, unitBytes, boundaries, total: byte };
}

export class SelectionEditor {
  constructor(root, text) {
    this.root = root;
    this.text = text;
    this.area = root.querySelector('#bundle');
    this.area.value = text;
    this.fields = {
      startLine: root.querySelector('#start-line'),
      startColumn: root.querySelector('#start-column'),
      endLine: root.querySelector('#end-line'),
      endColumn: root.querySelector('#end-column'),
    };
    this.byteFields = {
      start: root.querySelector('#start-byte'),
      end: root.querySelector('#end-byte'),
    };
    this.lines = text.split('\n');
    this.starts = [];
    let offset = 0;
    for (const line of this.lines) {
      this.starts.push(offset);
      offset += line.length + 1;
    }
    this.byteMap = buildByteMap(text);
    this.mode = 'points';
  }

  offset(point) {
    const line = this.lines[point.line];
    if (line === undefined || point.column < 0 || point.column > line.length) {
      throw new Error('选区超出生成文件');
    }
    return this.starts[point.line] + point.column;
  }

  point(offset) {
    const index = this.starts.findLastIndex(start => start <= offset);
    return {
      line: index,
      column: offset - this.starts[index],
    };
  }

  assertByteBoundary(offset, label) {
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new Error(label + '须为非负整数');
    }
    if (offset > this.byteMap.total) {
      throw new Error(label + '=' + offset + ' 超出构建的 UTF-8 字节长度 ' + this.byteMap.total);
    }
    if (this.byteMap.boundaryUnits.has(offset)) {
      return;
    }
    const boundaries = this.byteMap.boundaries;
    let low = 0;
    let high = boundaries.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (boundaries[middle] <= offset) low = middle;
      else high = middle;
    }
    const charStart = boundaries[low];
    const charEnd = boundaries[low + 1] ?? this.byteMap.total;
    const unitStart = this.byteMap.boundaryUnits.get(charStart);
    const character = String.fromCodePoint(this.text.codePointAt(unitStart));
    throw new Error(
      label + '=' + offset + ' 切进了 UTF-8 字符「' + character + '」的半个字符'
      + '（字节 ' + charStart + '–' + charEnd + '），边界必须对齐字符起点',
    );
  }

  unitAtByte(offset) {
    this.assertByteBoundary(offset, '字节偏移');
    return this.byteMap.boundaryUnits.get(offset);
  }

  byteAtUnit(unit) {
    if (this.byteMap.unitBytes.has(unit)) {
      return this.byteMap.unitBytes.get(unit);
    }
    throw new Error('选区边界落在 UTF-16 代理对中间');
  }

  getPoint() {
    const start = {
      line: integerField(this.fields.startLine),
      column: integerField(this.fields.startColumn),
    };
    const end = {
      line: integerField(this.fields.endLine),
      column: integerField(this.fields.endColumn),
    };
    if (this.offset(end) <= this.offset(start)) {
      throw new Error('终点须在起点之后');
    }
    return { start, end };
  }

  getBytes() {
    const start = byteField(this.byteFields.start, '起始字节');
    const end = byteField(this.byteFields.end, '结束字节');
    this.assertByteBoundary(start, '起始字节');
    this.assertByteBoundary(end, '结束字节');
    if (end <= start) {
      throw new Error('字节选区须左闭右开，且结束字节在起始字节之后');
    }
    return { bytes: { start, end } };
  }

  get() {
    return this.mode === 'bytes' ? this.getBytes() : this.getPoint();
  }

  set(start, end) {
    const first = this.offset(start);
    const last = this.offset(end);
    this.fields.startLine.value = start.line + 1;
    this.fields.startColumn.value = start.column + 1;
    this.fields.endLine.value = end.line + 1;
    this.fields.endColumn.value = end.column + 1;
    this.area.setSelectionRange(first, last);
    this.mode = 'points';
    this.syncByteFields(first, last);
  }

  setBytes(startByte, endByte) {
    const firstUnit = this.unitAtByte(startByte);
    const lastUnit = this.unitAtByte(endByte);
    const start = this.point(firstUnit);
    const end = this.point(lastUnit);
    this.fields.startLine.value = start.line + 1;
    this.fields.startColumn.value = start.column + 1;
    this.fields.endLine.value = end.line + 1;
    this.fields.endColumn.value = end.column + 1;
    this.byteFields.start.value = startByte;
    this.byteFields.end.value = endByte;
    this.area.setSelectionRange(firstUnit, lastUnit);
    this.mode = 'bytes';
  }

  syncByteFields(firstUnit, lastUnit) {
    try {
      this.byteFields.start.value = this.byteAtUnit(firstUnit);
      this.byteFields.end.value = this.byteAtUnit(lastUnit);
    } catch {
      this.byteFields.start.value = '';
      this.byteFields.end.value = '';
    }
  }

  /** Adopt the server-normalized bounds (points and/or bytes). */
  syncBounds(bounds) {
    if (bounds?.bytes && Number.isSafeInteger(bounds.bytes.start) && Number.isSafeInteger(bounds.bytes.end)) {
      this.setBytes(bounds.bytes.start, bounds.bytes.end);
      return;
    }
    if (bounds?.start && bounds?.end) {
      this.set(bounds.start, bounds.end);
    }
  }

  fromText() {
    const { selectionStart, selectionEnd } = this.area;
    if (selectionStart === selectionEnd) {
      throw new Error('请先在脚本中选取一段文字');
    }
    this.set(this.point(selectionStart), this.point(selectionEnd));
  }

  /** Convert the current textarea UTF-16 selection into UTF-8 byte offsets. */
  bytesFromText() {
    const { selectionStart, selectionEnd } = this.area;
    if (selectionStart === selectionEnd) {
      throw new Error('请先在脚本中选取一段文字');
    }
    const start = this.byteAtUnit(selectionStart);
    const end = this.byteAtUnit(selectionEnd);
    this.byteFields.start.value = start;
    this.byteFields.end.value = end;
    this.mode = 'bytes';
    return { bytes: { start, end } };
  }

  useByteFields() {
    this.mode = 'bytes';
    return this.getBytes();
  }

  showInText() {
    if (this.mode === 'bytes') {
      const { bytes } = this.getBytes();
      this.setBytes(bytes.start, bytes.end);
    } else {
      const { start, end } = this.getPoint();
      this.set(start, end);
    }
    this.area.focus();
  }
}
