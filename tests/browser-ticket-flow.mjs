import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { readPublication } from '../assembly/publication.mjs';
import { serveWorkspace } from '../web/server.mjs';
import { checkReceipt } from '../review/receipt-check.mjs';

const source = fileURLToPath(new URL('../', import.meta.url));
const runCommand = promisify(execFile);

async function browserPath() {
  const choices = [
    process.env.MAP_ATLAS_CHROMIUM,
    '/usr/bin/chromium',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean);
  for (const filename of choices) {
    try {
      await access(filename);
      return filename;
    } catch {
      // try next
    }
  }
  throw new Error('set MAP_ATLAS_CHROMIUM to an installed Chrome or Edge executable');
}

async function until(read, label, timeoutMs = 24000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(120);
  }
  throw new Error('timed out waiting for ' + label);
}

class DevTools {
  constructor(socket) {
    this.socket = socket;
    this.next = 1;
    this.pending = new Map();
    socket.addEventListener('message', event => {
      const msg = JSON.parse(event.data);
      const reply = this.pending.get(msg.id);
      if (reply) {
        clearTimeout(reply.timer);
        this.pending.delete(msg.id);
        if (msg.error) reply.reject(new Error(msg.error.message));
        else reply.resolve(msg.result);
      }
    });
    socket.addEventListener('close', () => {
      for (const reply of this.pending.values()) {
        clearTimeout(reply.timer);
        reply.reject(new Error('DevTools WebSocket closed'));
      }
      this.pending.clear();
    });
  }

  send(method, params = {}) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('DevTools did not reply to ' + method));
      }, 8000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const reply = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (reply.exceptionDetails) {
      throw new Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
    }
    return reply.result.value;
  }

  close() {
    this.socket.close();
  }
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DevTools connection timed out')), 5000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('DevTools connection failed')); }, { once: true });
  });
  return new DevTools(socket);
}

async function inspect(devtools, selector) {
  return devtools.evaluate('document.querySelector(' + JSON.stringify(selector) + ')?.textContent || ""');
}

async function click(devtools, selector) {
  await devtools.evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
}

async function status(devtools, expected) {
  return until(async () => {
    const text = await inspect(devtools, '#status');
    if (text.includes(expected)) return text;
    const error = await devtools.evaluate('document.querySelector("#status")?.dataset.error');
    if (error === 'yes') throw new Error('workbench reported: ' + text);
    return null;
  }, 'status ' + expected);
}

async function openDevTools(profile, child) {
  const endpoint = await until(async () => {
    if (child.exitCode !== null) throw new Error('Chromium exited with ' + child.exitCode);
    try {
      const filename = path.join(profile, 'DevToolsActivePort');
      const port = (await readFile(filename, 'utf8')).split(/\r?\n/)[0];
      return /^\d+$/.test(port) ? 'http://127.0.0.1:' + port : null;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }
  }, 'Chromium DevTools');
  const targets = await (await fetch(endpoint + '/json/list')).json();
  const target = targets.find(item => item.type === 'page');
  assert.ok(target?.webSocketDebuggerUrl);
  return { devtools: await connect(target.webSocketDebuggerUrl), endpoint };
}

async function stop(child) {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit');
    child.kill();
    await exit;
  }
}

async function launchSeat(executable, root, name, downloads) {
  const profile = path.join(root, 'profile-' + name);
  await mkdir(profile, { recursive: true });
  const child = spawn(executable, [
    '--headless=new',
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--user-data-dir=' + profile,
    'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  const { devtools } = await openDevTools(profile, child);
  await devtools.send('Page.enable');
  await devtools.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  return { child, devtools, profile };
}

async function downloadedTickets(downloads) {
  const files = await readdir(downloads);
  const names = files.filter(filename => /^atlas-[a-f0-9]{12}\.json$/.test(filename));
  const tickets = [];
  for (const name of names) {
    tickets.push(JSON.parse(await readFile(path.join(downloads, name), 'utf8')));
  }
  return tickets;
}

async function waitForNewTicket(downloads, knownIds) {
  const ticket = await until(async () => {
    const tickets = await downloadedTickets(downloads);
    return tickets.find(item => !knownIds.has(item.id)) || null;
  }, 'new downloaded ticket');
  return ticket;
}

const executable = await browserPath();
const workspace = await readPublication(path.join(source, 'dist'));
const server = await serveWorkspace(workspace);
const root = await mkdtemp(path.join(source, '.atlas-test-'));
const downloads = path.join(root, 'downloads');
await mkdir(downloads, { recursive: true });

const transect = workspace.manifest.windows.find(item => item.id === 'transect');
const grid = workspace.trace.grid;
const byteStart = workspace.bytes.byteAtUnit(grid.offset(transect.start));
const byteEnd = workspace.bytes.byteAtUnit(grid.offset(transect.end));

let seatA;
let seatB;
try {
  seatA = await launchSeat(executable, root, 'a', downloads);
  seatB = await launchSeat(executable, root, 'b', downloads);

  // ---- Seat A: byte selection -> capture -> issue -> download ----
  const devA = seatA.devtools;
  await devA.send('Page.navigate', { url: server.origin });
  await until(() => devA.evaluate('document.body?.dataset.ready === "true"'), 'seat A ready');
  const seatABadge = await inspect(devA, '#seat-id');
  assert.match(seatABadge, /^本席 [a-f0-9]{8}$/);
  const seatAShort = seatABadge.replace(/^本席\s*/, '');

  await devA.evaluate(
    'document.querySelector("#start-byte").value = ' + byteStart + ';'
    + 'document.querySelector("#end-byte").value = ' + byteEnd + ';',
  );
  await click(devA, '#inspect-bytes');
  await status(devA, '交接待核对');
  const inspectionA = await inspect(devA, '#inspection');
  assert.match(inspectionA, /原字节选区 14 – 356 字节/);
  assert.match(inspectionA, /签出对应源码/);
  assert.match(inspectionA, /survey\/east\.js/);
  assert.match(inspectionA, /survey\/west\.js/);

  await click(devA, '#capture');
  await status(devA, '已收录 3 条现场记录');
  await click(devA, '#inspect');
  await status(devA, '本选区可以签发');

  await click(devA, '#issue');
  await status(devA, '已领取当前票号');
  const packetA = await inspect(devA, '#packet');
  assert.match(packetA, new RegExp('现场号 r1 · 签发席 ' + seatAShort));
  await click(devA, '#packet button');
  const ticketA = await until(async () => {
    const tickets = await downloadedTickets(downloads);
    return tickets.length ? tickets[0] : null;
  }, 'seat A ticket download');
  assert.equal(ticketA.run, 'r1');
  assert.equal(ticketA.seat.slice(0, 8), seatAShort);
  assert.deepEqual(ticketA.selection.bytes, { start: byteStart, end: byteEnd });
  assert.equal(checkReceipt(workspace, ticketA).valid, true);
  assert.equal(ticketA.excerpts.length, 2);

  // ---- Seat B: open the ticket JSON, locate, recapture, reissue ----
  const devB = seatB.devtools;
  await devB.send('Page.navigate', { url: server.origin });
  await until(() => devB.evaluate('document.body?.dataset.ready === "true"'), 'seat B ready');
  const seatBBadge = await inspect(devB, '#seat-id');
  const seatBShort = seatBBadge.replace(/^本席\s*/, '');
  assert.notEqual(seatBShort, seatAShort, 'two seats must show distinct seat ids');

  await devB.evaluate(
    'document.querySelector("#ticket-paste").value = ' + JSON.stringify(JSON.stringify(ticketA)) + ';',
  );
  await click(devB, '#import-ticket');
  await until(async () => {
    const text = await inspect(devB, '#ticket-view');
    return text.includes('同一构建') && text.includes('票复核通过') ? text : null;
  }, 'ticket imported at seat B');
  const ticketViewB = await inspect(devB, '#ticket-view');
  assert.match(ticketViewB, new RegExp('票 ' + ticketA.id.slice(0, 12)));
  assert.match(ticketViewB, new RegExp('票内现场编号 r1 · 签发席 ' + seatAShort));
  assert.match(ticketViewB, /原字节选区 14 – 356 字节/);
  assert.match(ticketViewB, /在本席定位原选区/);
  assert.match(ticketViewB, /重新采集现场并换发/);

  // Locate the original byte selection in the same build.
  await click(devB, '#ticket-view .ticket-actions button');
  await status(devB, '已从同一构建定位原选区');
  const byteFields = await devB.evaluate(
    '({ start: document.querySelector("#start-byte").value,'
    + ' end: document.querySelector("#end-byte").value,'
    + ' sl: document.querySelector("#start-line").value,'
    + ' sc: document.querySelector("#start-column").value })',
  );
  assert.equal(Number(byteFields.start), byteStart);
  assert.equal(Number(byteFields.end), byteEnd);
  assert.equal(Number(byteFields.sl), 2); // transect starts at line 2 (1-based)
  assert.equal(Number(byteFields.sc), 1);

  // Reissue: the panel triggers a fresh capture in seat B then issues.
  await click(devB, '#ticket-view .ticket-actions button.primary');
  await status(devB, '换发新票');
  const packetBText = await inspect(devB, '#packet');
  assert.match(packetBText, new RegExp('现场号 r1 · 签发席 ' + seatBShort));
  assert.match(packetBText, new RegExp('换发自旧票 ' + ticketA.id.slice(0, 12)));

  await click(devB, '#packet button');
  const ticketB = await waitForNewTicket(downloads, new Set([ticketA.id]));
  assert.notEqual(ticketB.id, ticketA.id);
  assert.equal(ticketB.run, 'r1'); // same scene number on the other seat...
  assert.notEqual(ticketB.seat, ticketA.seat); // ...but a different seat identity
  assert.equal(ticketB.seat.slice(0, 8), seatBShort);
  assert.equal(ticketB.reissuedFrom, ticketA.id);
  assert.deepEqual(ticketB.selection.bytes, ticketA.selection.bytes);
  assert.equal(checkReceipt(workspace, ticketB).valid, true);
  assert.equal(checkReceipt(workspace, ticketA).valid, true);

  // Seat B's own history lists exactly its reissued ticket; the imported
  // ticket was never issued into B's packet shelf.
  const historyB = await inspect(devB, '#history');
  assert.match(historyB, new RegExp(ticketB.id.slice(0, 8)));
  assert.doesNotMatch(historyB, new RegExp('领取 ' + ticketA.id.slice(0, 8)));

  const evidence = {
    build: workspace.id,
    byteRange: { start: byteStart, end: byteEnd },
    seatA: { short: seatAShort, full: ticketA.seat, ticket: ticketA.id, run: ticketA.run },
    seatB: { short: seatBShort, full: ticketB.seat, ticket: ticketB.id, run: ticketB.run, reissuedFrom: ticketB.reissuedFrom },
  };
  process.stdout.write(JSON.stringify({ ok: true, ...evidence }, null, 2) + '\n');
  const receiptBPath = path.join(downloads, 'atlas-' + ticketB.id.slice(0, 12) + '.json');
  const cli = await runCommand(process.execPath, [
    'cli/main.mjs', 'check-receipt', '--receipt', receiptBPath, '--json',
  ], { cwd: source, windowsHide: true });
  const offline = JSON.parse(cli.stdout);
  assert.equal(offline.valid, true);
  assert.equal(offline.receipt, ticketB.id);
} finally {
  seatA?.devtools?.close();
  seatB?.devtools?.close();
  await stop(seatA?.child);
  await stop(seatB?.child);
  await server.close();
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
