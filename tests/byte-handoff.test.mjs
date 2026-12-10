import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkspace } from '../assembly/workspace.mjs';
import { parseArguments } from '../cli/options.mjs';
import { ByteGrid } from '../origin/bytes.mjs';
import { ObservationLog } from '../diagnostics/observations.mjs';
import { HandoffDesk } from '../review/handoff.mjs';
import { readSelection } from '../review/decision.mjs';
import { checkReceipt } from '../review/receipt-check.mjs';
import { serveWorkspace } from '../web/server.mjs';
import { fixture, fullReadings, resource, selection } from './fixtures.mjs';

const SEAT_A = 'aaaaaaaa-1111-2222-3333-444444444444';
const SEAT_B = 'bbbbbbbb-5555-6666-7777-888888888888';

function windowBytes(workspace, id) {
  const window = workspace.manifest.windows.find(item => item.id === id);
  const grid = workspace.trace.grid;
  return {
    build: workspace.id,
    mode: 'bytes',
    bytes: {
      start: workspace.bytes.byteAtUnit(grid.offset(window.start)),
      end: workspace.bytes.byteAtUnit(grid.offset(window.end)),
    },
  };
}

function deskFor(workspace, seat) {
  const log = new ObservationLog(workspace, resource, seat);
  return { log, desk: new HandoffDesk(workspace, log, seat) };
}

test('ByteGrid maps UTF-8 offsets to UTF-16 points and rejects half characters', async () => {
  const workspace = await fixture();
  const bytes = workspace.bytes;
  assert.equal(bytes.total, Buffer.byteLength(workspace.bundle, 'utf8'));
  const transect = windowBytes(workspace, 'transect');
  assert.deepEqual(transect.bytes, { start: 14, end: 356 });
  const bounds = readSelection(workspace, transect);
  const pointWindow = selection(workspace, 'transect');
  assert.deepEqual(bounds.start, pointWindow.start);
  assert.deepEqual(bounds.end, pointWindow.end);
  assert.equal(bounds.units, 326);

  // The CJK reading on bundle line 3: 东 starts at byte 80 and spans 80..83.
  const dongUnit = workspace.bundle.indexOf('东');
  const dongByte = Buffer.byteLength(workspace.bundle.slice(0, dongUnit), 'utf8');
  assert.equal(dongByte, 80);
  const dong = bytes.interval(dongByte, dongByte + 3);
  const point = workspace.trace.grid.position(dong.startUnit);
  assert.equal(workspace.trace.grid.slice(point, workspace.trace.grid.position(dong.endUnit)), '东');
  assert.throws(() => bytes.interval(dongByte + 1, dongByte + 4), error =>
    error.code === 'byte-half-character' && /半个字符/.test(error.message) && /东/.test(error.message));
  assert.throws(() => bytes.interval(dongByte + 2, dongByte + 3), /半个字符/);

  // The astral emoji 🌱 is four UTF-8 bytes but two UTF-16 units.
  const emojiUnit = workspace.bundle.indexOf('🌱');
  const emojiByte = Buffer.byteLength(workspace.bundle.slice(0, emojiUnit), 'utf8');
  assert.equal(Buffer.byteLength('🌱'), 4);
  assert.equal(workspace.bundle.codePointAt(emojiUnit) > 0xffff, true);
  assert.throws(() => bytes.interval(emojiByte + 1, emojiByte + 4), /🌱.*半个字符|半个字符.*🌱/);
  assert.throws(() => bytes.interval(emojiByte, emojiByte), /左闭右开/);
  assert.throws(() => bytes.interval(bytes.total + 1, bytes.total + 2), /字节长度/);
  assert.throws(() => bytes.interval(300, 100), /左闭右开/);
});

test('byte selection crossing unattributed assembly body stops and never issues', async () => {
  const workspace = await fixture();
  const { log, desk } = deskFor(workspace, SEAT_A);
  const run = log.collect(fullReadings(workspace));
  const crossed = windowBytes(workspace, 'cross-margin');
  const output = desk.issue(crossed, run.id);
  assert.equal(output.receipt, null);
  assert.equal(output.decision.allowed, false);
  const gap = output.decision.issues.find(item => item.reason === 'unmapped');
  assert.ok(gap);
  assert.equal(gap.units, 26);
  assert.equal(desk.inventory().length, 0);
  // The same stop is reported by inspection, including the checkout gap list.
  const inspected = workspace.trace.inspect(
    readSelection(workspace, crossed).start,
    readSelection(workspace, crossed).end,
  );
  assert.equal(inspected.problems.unmapped, 26);
});

test('issued ticket preserves the original byte range and the issuing seat', async () => {
  const workspace = await fixture();
  const { log, desk } = deskFor(workspace, SEAT_A);
  const run = log.collect(fullReadings(workspace));
  assert.equal(run.id, 'r1');
  assert.equal(run.seat, SEAT_A);
  const byteSelection = windowBytes(workspace, 'transect');
  const receipt = desk.issue(byteSelection, run.id).receipt;
  assert.ok(receipt);
  assert.equal(receipt.run, 'r1');
  assert.equal(receipt.seat, SEAT_A);
  assert.deepEqual(receipt.scene, { number: 'r1', seat: SEAT_A });
  assert.deepEqual(receipt.selection.bytes, { start: 14, end: 356 });
  assert.equal(checkReceipt(workspace, receipt).valid, true);
  // Re-normalizing the persisted selection is idempotent.
  const again = readSelection(workspace, receipt.selection);
  assert.deepEqual(again.bytes, receipt.selection.bytes);
});

test('a successor at another seat opens the ticket, locates it, recaptures and reissues', async () => {
  const workspace = await fixture();

  // Seat A issues the original ticket from a byte selection.
  const seatA = deskFor(workspace, SEAT_A);
  const runA = seatA.log.collect(fullReadings(workspace));
  const byteSelection = windowBytes(workspace, 'transect');
  const ticketA = seatA.desk.issue(byteSelection, runA.id).receipt;
  assert.equal(ticketA.run, 'r1');

  // Seat B is a fresh notebook: its capture numbering also starts at r1.
  const seatB = deskFor(workspace, SEAT_B);
  const opened = seatB.desk.importTicket(ticketA);
  assert.equal(opened.buildMatch, true);
  assert.equal(opened.verification.valid, true);
  assert.equal(opened.canLocate, true);
  assert.equal(opened.canReissue, true);
  assert.deepEqual(opened.selection.bytes, ticketA.selection.bytes);
  assert.deepEqual(opened.selection.start, ticketA.selection.start);
  assert.notEqual(opened.seat, ticketA.seat);

  // Holding only the old ticket with no scene in this seat cannot reissue.
  assert.throws(() => seatB.desk.issue(byteSelection, 'r1'), /capture does not exist in this session/);
  const withoutRun = seatB.desk.issue(byteSelection, null);
  assert.equal(withoutRun.receipt, null);
  assert.ok(withoutRun.decision.issues.some(item => item.reason === 'missing-witness'));

  // Seat B recaptures: the same local number r1 now names seat B's scene.
  const runB = seatB.log.collect(fullReadings(workspace));
  assert.equal(runB.id, 'r1');
  assert.equal(runB.seat, SEAT_B);

  const reissued = seatB.desk.issue(
    { ...byteSelection, reissue: ticketA.id },
    runB.id,
    { reissue: ticketA.id },
  ).receipt;
  assert.ok(reissued);
  assert.notEqual(reissued.id, ticketA.id);
  assert.equal(reissued.run, 'r1');
  assert.equal(reissued.seat, SEAT_B);
  assert.notEqual(reissued.seat, ticketA.seat);
  assert.equal(reissued.reissuedFrom, ticketA.id);
  assert.equal(checkReceipt(workspace, reissued).valid, true);
  assert.equal(checkReceipt(workspace, ticketA).valid, true);
  // The old ticket remains a distinct, independently verifiable artifact.
  assert.notDeepEqual(
    { id: ticketA.id, seat: ticketA.seat, run: ticketA.run },
    { id: reissued.id, seat: reissued.seat, run: reissued.run },
  );
  const inventory = seatB.desk.inventory();
  assert.equal(inventory.length, 1);
  assert.equal(inventory[0].reissuedFrom, ticketA.id);
});

test('a ticket from another build is view-only and cannot drive a reissue', async () => {
  const sample = await fixture();
  const sampleSeat = deskFor(sample, SEAT_A);
  const run = sampleSeat.log.collect(fullReadings(sample));
  const ticket = sampleSeat.desk.issue(windowBytes(sample, 'transect'), run.id).receipt;

  const foreign = createWorkspace({
    label: 'foreign rehearsal',
    file: 'other.js',
    sourceFiles: ['other.js'],
    regions: [{
      id: 'foreign-region',
      title: '外地区',
      owner: 'other-team',
      source: 'other.js',
      start: { line: 0, column: 0 },
      end: { line: 1, column: 2 },
    }],
    sites: [{ label: 'foreign-check', region: 'foreign-region' }],
    steps: [
      { id: 'src', kind: 'copy', source: 'other.js', end: { line: 1, column: 2 } },
      { id: 'launch', kind: 'literal', text: "\nglobalThis.mapAtlasRun = function () { return [atlasOther()]; };\n" },
    ],
    windows: [{ id: 'w', title: '外地窗口', first: 'src', last: 'src' }],
  }, [{
    name: 'other.js',
    text: "globalThis.atlasOther = function () {\n  globalThis.atlasObserve('foreign-check', new Error('交接现场').stack);\n  return 1;\n};\n",
  }]);
  assert.notEqual(foreign.id, sample.id);

  const foreignSeat = deskFor(foreign, SEAT_B);
  const opened = foreignSeat.desk.importTicket(ticket);
  assert.equal(opened.buildMatch, false);
  assert.equal(opened.canLocate, false);
  assert.equal(opened.canReissue, false);
  assert.ok(opened.verification.issues.some(issue => issue.code === 'receipt-build'));
  assert.match(opened.selectionError, /current build/);
  assert.throws(() => foreignSeat.desk.issue(ticket.selection, null), /current build/);
});

test('loopback API exposes byte inspection, ticket import and seat-scoped reissue', async () => {
  const workspace = await fixture();
  const server = await serveWorkspace(workspace);
  async function post(op, input = {}, id) {
    return fetch(server.origin + '/api/' + op, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(id ? { 'X-Atlas-Session': id } : {}) },
      body: JSON.stringify(input),
    });
  }
  try {
    const seatA = await (await post('open')).json();
    const seatB = await (await post('open')).json();
    const bytes = windowBytes(workspace, 'transect').bytes;

    const half = await post('inspect', { build: workspace.id, bytes: { start: 81, end: 84 } }, seatA.session);
    assert.equal(half.status, 400);
    assert.match((await half.json()).error, /半个字符/);

    const inspected = await (await post('inspect', { build: workspace.id, bytes }, seatA.session)).json();
    assert.deepEqual(inspected.bounds.bytes, bytes);
    assert.equal(inspected.checkout.length, 2);
    assert.equal(inspected.decision.allowed, false); // no capture yet

    const captureA = await (await post('collect', fullReadings(workspace, seatA.resource), seatA.session)).json();
    const issued = await (await post('issue', { build: workspace.id, bytes, run: captureA.id }, seatA.session)).json();
    assert.ok(issued.receipt);
    const ticketA = issued.receipt;
    assert.equal(ticketA.seat, seatA.session);

    // Seat B opens the downloaded-style ticket through the import endpoint.
    const imported = await (await post('import-ticket', ticketA, seatB.session)).json();
    assert.equal(imported.buildMatch, true);
    assert.equal(imported.verification.valid, true);
    assert.deepEqual(imported.selection.bytes, bytes);

    // The old scene number r1 does not exist in seat B until B captures.
    const stale = await post('issue', { build: workspace.id, bytes, run: ticketA.run }, seatB.session);
    assert.equal(stale.status, 400);
    assert.match((await stale.json()).error, /capture does not exist/);

    const captureB = await (await post('collect', fullReadings(workspace, seatB.resource), seatB.session)).json();
    assert.equal(captureB.id, 'r1');
    assert.equal(captureB.seat, seatB.session);
    const reissuedResponse = await post('issue', {
      build: workspace.id, bytes, run: captureB.id, reissue: ticketA.id,
    }, seatB.session);
    assert.equal(reissuedResponse.status, 200);
    const { receipt: ticketB } = await reissuedResponse.json();
    assert.ok(ticketB);
    assert.notEqual(ticketB.id, ticketA.id);
    assert.notEqual(ticketB.seat, ticketA.seat);
    assert.equal(ticketB.reissuedFrom, ticketA.id);

    // Packets stay private to the issuing notebook even after import.
    assert.equal((await post('pickup', { id: ticketA.id }, seatB.session)).status, 400);
    assert.equal((await post('pickup', { id: ticketB.id }, seatB.session)).status, 200);
    const statusB = await (await post('status', {}, seatB.session)).json();
    assert.equal(statusB.seat, seatB.session);
    assert.equal(statusB.captures[0].seat, seatB.session);
  } finally {
    await server.close();
  }
});

test('CLI trace accepts a UTF-8 byte range and rejects mixed coordinate modes', () => {
  assert.deepEqual(parseArguments(['trace', '--bytes', '14-356']).options.bytes, { start: 14, end: 356 });
  assert.throws(() => parseArguments(['trace', '--bytes', '14']), /START-END/);
  assert.throws(() => parseArguments(['trace', '--bytes', '14-356', '--window', 'transect']), /both/);
  assert.throws(() => parseArguments(['trace', '--bytes', '14-356', '--from', '1:1']), /both/);
});

test('ByteGrid is a strict character-boundary index for arbitrary CJK text', () => {
  const grid = new ByteGrid('东区 · 🌱\n交接\n', 'mini.js');
  assert.equal(grid.total, Buffer.byteLength('东区 · 🌱\n交接\n', 'utf8'));
  // Every character start is accepted and round-trips through points.
  let byte = 0;
  for (const char of '东区 · 🌱\n交接\n') {
    const length = Buffer.byteLength(char, 'utf8');
    assert.doesNotThrow(() => grid.assertBoundary(byte));
    byte += length;
  }
  assert.equal(byte, grid.total);
  assert.throws(() => grid.interval(1, grid.total), /半个字符/);
});
