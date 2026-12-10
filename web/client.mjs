import { Rehearsal } from './capture.mjs';
import { SelectionEditor } from './selection.mjs';
import {
  options,
  paintBuild,
  paintCapture,
  paintContext,
  paintHistory,
  paintInspection,
  paintPacket,
  paintRegion,
  paintTicketImport,
  seatShort,
} from './render.mjs';

const element = id => document.getElementById(id);

class Notebook {
  constructor() {
    this.session = null;
    this.seat = null;
    this.workspace = null;
    this.run = null;
    this.busy = false;
    this.imported = null;
    this.lastStatus = null;
  }

  async request(operation, data = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (this.session) {
      headers['X-Atlas-Session'] = this.session;
    }
    const response = await fetch('/api/' + operation, {
      method: 'POST',
      headers,
      body: JSON.stringify(data),
    });
    const value = await response.json();
    if (!response.ok) {
      throw new Error(value.error || '本地请求失败');
    }
    return value;
  }

  message(text, error = false) {
    const status = element('status');
    status.textContent = text;
    status.dataset.error = error ? 'yes' : 'no';
  }

  async perform(action) {
    if (this.busy) {
      return;
    }
    this.busy = true;
    const controls = Array.from(document.querySelectorAll('button, select, input, textarea'));
    controls.forEach(control => { control.disabled = true; });
    try {
      await action();
    } catch (error) {
      this.message(error.message, true);
    } finally {
      this.busy = false;
      controls.forEach(control => { control.disabled = false; });
    }
  }

  bind(id, type, action) {
    element(id).addEventListener(type, () => this.perform(action));
  }

  input() {
    return {
      ...this.editor.get(),
      build: this.workspace.build,
      run: this.run,
    };
  }

  async inspect() {
    const result = await this.request('inspect', this.input());
    this.editor.syncBounds(result.bounds);
    paintInspection(element('inspection'), result);
    paintContext(element('context'), result.context);
    this.message(result.decision.allowed ? '本选区可以签发。' : '交接待核对，见选区处理项。');
    return result;
  }

  async inspectBytes() {
    this.editor.useByteFields();
    return this.inspect();
  }

  async useWindow() {
    const id = element('windows').value;
    const selection = this.workspace.windows.find(window => window.id === id);
    this.editor.set(selection.start, selection.end);
    return this.inspect();
  }

  async showRegion() {
    const value = await this.request('region', { id: element('regions').value });
    paintRegion(element('region-info'), value, (start, end) => this.perform(async () => {
      this.editor.set(start, end);
      await this.inspect();
    }));
  }

  async focus(position) {
    const result = await this.request('context', { position });
    paintContext(element('context'), result);
    this.message('已定位现场对应的源码。');
  }

  presentRun(run) {
    paintCapture(element('capture-info'), run, position => this.perform(() => this.focus(position)));
  }

  async capture() {
    const capture = await this.rehearsal.record();
    const run = await this.request('collect', capture.batch);
    this.run = run.id;
    await this.refreshHistory();
    this.presentRun(run);
    await this.inspect();
    this.message(run.id + '（席 ' + seatShort(run.seat) + '）已收录 ' + run.events.length + ' 条现场记录。');
    return run;
  }

  async chooseRun() {
    this.run = element('runs').value || null;
    if (this.run) {
      this.presentRun(await this.request('run', { id: this.run }));
    } else {
      element('capture-info').replaceChildren();
    }
    await this.inspect();
  }

  async issue(reissueId = null) {
    const payload = this.input();
    if (reissueId) {
      payload.reissue = reissueId;
    }
    const result = await this.request('issue', payload);
    if (!result.receipt) {
      await this.inspect();
      this.message('签发被搁置，待处理项列在选区下方。');
      return null;
    }
    await this.refreshHistory();
    await this.pickup(result.receipt.id);
    if (reissueId) {
      this.message('已用本席新现场换发新票 ' + result.receipt.id.slice(0, 12) + '（旧票 ' + reissueId.slice(0, 8) + '）。');
    }
    return result.receipt;
  }

  async pickup(id) {
    const packet = await this.request('pickup', { id });
    paintPacket(element('packet'), packet);
    this.message('已领取当前票号的源码摘录和现场证据。');
  }

  async refreshHistory() {
    const state = await this.request('status');
    this.lastStatus = state;
    const choices = [{ id: '', total: 0 }, ...state.captures];
    options(element('runs'), choices, run => run.id, run =>
      run.id ? run.id + ' · 席 ' + seatShort(run.seat) + ' · ' + run.accepted + '/' + run.total
        : '无现场');
    element('runs').value = this.run ?? '';
    paintHistory(element('history'), state, id => this.perform(() => this.pickup(id)));
  }

  async importTicketPayload(ticket) {
    const view = await this.request('import-ticket', ticket);
    this.imported = view;
    paintTicketImport(element('ticket-view'), view, {
      locate: () => this.locateImportedTicket(),
      reissue: () => this.reissueFromImportedTicket(),
    });
    if (view.buildMatch && view.canReissue) {
      this.message('已打开票 ' + String(view.ticketId).slice(0, 8) + '：同一构建，可定位原选区；换发需先采集本席现场。');
    } else if (!view.buildMatch) {
      this.message('票属于其他构建（票 ' + String(view.ticket?.build).slice(0, 8)
        + ' / 本机 ' + view.currentBuild.slice(0, 8) + '），仅可查看，不能换发。', true);
    } else {
      this.message('票未通过本构建复核，仅可查看。', true);
    }
    return view;
  }

  async readTicketControls() {
    const fileInput = element('ticket-file');
    if (fileInput.files && fileInput.files[0]) {
      const text = await fileInput.files[0].text();
      try {
        return JSON.parse(text);
      } catch {
        throw new Error('票文件不是有效的 JSON');
      }
    }
    const pasted = element('ticket-paste').value.trim();
    if (pasted) {
      try {
        return JSON.parse(pasted);
      } catch {
        throw new Error('粘贴内容不是有效的交接 JSON');
      }
    }
    throw new Error('请选择交接 JSON 文件或粘贴票内容');
  }

  async locateImportedTicket() {
    const view = this.imported;
    if (!view || !view.buildMatch) {
      throw new Error('票与本机当前构建不同，只能查看票内冻结摘录');
    }
    if (view.selectionError || !view.selection) {
      throw new Error('票内选区无法在本构建定位：' + (view.selectionError || '缺少选区'));
    }
    this.editor.syncBounds(view.selection);
    await this.inspect();
    const bytes = view.selection.bytes;
    this.message('已从同一构建定位原选区' + (bytes ? '（字节 ' + bytes.start + '–' + bytes.end + '）' : '')
      + '；确认映射后请采集本席现场再换发。');
  }

  async reissueFromImportedTicket() {
    const view = this.imported;
    if (!view || !view.canReissue) {
      throw new Error('旧票当前只供查看：需要同一构建且票复核通过，并先在本席采集现场');
    }
    if (!this.run) {
      this.message('本席还没有现场，先重新采集…');
      await this.capture();
    }
    if (!this.run) {
      throw new Error('尚未取得本席现场，不能换发');
    }
    const receipt = await this.issue(view.ticketId);
    if (receipt) {
      // Mark the opened ticket panel as superseded by the new receipt.
      paintTicketImport(element('ticket-view'), {
        ...view,
        supersededBy: receipt.id,
      }, {
        locate: () => this.locateImportedTicket(),
        reissue: () => this.reissueFromImportedTicket(),
      });
    }
  }

  async open() {
    this.workspace = await this.request('open');
    this.session = this.workspace.session;
    this.seat = this.workspace.seat ?? this.session;
    this.editor = new SelectionEditor(document, this.workspace.text);
    this.rehearsal = new Rehearsal(this.workspace);
    element('title').textContent = this.workspace.title;
    element('build-id').textContent = this.workspace.build.slice(0, 12);
    element('seat-id').textContent = '本席 ' + this.seat.slice(0, 8);
    element('seat-id').title = '本席会话标识 ' + this.seat + '；另一席的相同现场编号（如 r1）靠它分辨';
    options(element('windows'), this.workspace.windows, item => item.id, item => item.title);
    options(element('regions'), this.workspace.regions, item => item.id, item => item.title);
    paintBuild(element('layout'), this.workspace);
    this.bind('windows', 'change', () => this.useWindow());
    this.bind('regions', 'change', () => this.showRegion());
    this.bind('runs', 'change', () => this.chooseRun());
    this.bind('capture', 'click', () => this.capture());
    this.bind('inspect', 'click', () => this.inspect());
    this.bind('inspect-bytes', 'click', () => this.inspectBytes());
    this.bind('issue', 'click', () => this.issue());
    this.bind('read-text', 'click', async () => {
      this.editor.fromText();
      await this.inspect();
    });
    this.bind('bytes-from-text', 'click', async () => {
      this.editor.bytesFromText();
      await this.inspect();
    });
    this.bind('show-text', 'click', () => this.editor.showInText());
    this.bind('import-ticket', 'click', async () => {
      const ticket = await this.readTicketControls();
      await this.importTicketPayload(ticket);
    });
    element('ticket-file').addEventListener('change', () => this.perform(async () => {
      const ticket = await this.readTicketControls();
      await this.importTicketPayload(ticket);
    }));
    await this.showRegion();
    await this.refreshHistory();
    await this.useWindow();
    document.body.dataset.ready = 'true';
  }
}

const notebook = new Notebook();
notebook.perform(() => notebook.open());
