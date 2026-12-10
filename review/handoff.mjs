import { digest } from '../origin/catalog.mjs';
import { assess } from './decision.mjs';
import { checkReceipt } from './receipt-check.mjs';
import { collateParts } from './checkout.mjs';
import { readSelection } from './decision.mjs';

function makePacket(workspace, decision, run, context) {
  const { start, end, bytes } = decision.selection;
  const parts = workspace.trace.window(start, end);
  const spans = collateParts(parts);
  const excerpts = spans.map(span => {
    const source = workspace.catalog.excerpt(span.source, span.start, span.end);
    const emitted = workspace.trace.grid.slice(span.generatedStart, span.generatedEnd);
    if (emitted !== source.text) {
      throw new Error('receipt text cannot be explained by its origin');
    }
    const entry = workspace.catalog.require(span.source);
    return {
      ...source,
      region: span.region,
      owner: span.owner,
      generatedStart: span.generatedStart,
      generatedEnd: span.generatedEnd,
      sourceBytes: {
        start: entry.bytes.byteAtUnit(entry.grid.offset(span.start)),
        end: entry.bytes.byteAtUnit(entry.grid.offset(span.end)),
      },
    };
  });
  const ids = new Set(decision.assignments.flatMap(item => item.evidence));
  const witnesses = run.events.filter(event => ids.has(event.id)).map(event => ({
    id: event.id,
    label: event.label,
    region: event.primary.region,
    generated: event.primary.position,
    original: event.primary.original,
  }));
  const packet = {
    build: workspace.id,
    file: workspace.manifest.file,
    seat: context.seat ?? run?.seat ?? null,
    run: run.id,
    scene: {
      number: run.id,
      seat: context.seat ?? run?.seat ?? null,
    },
    selection: decision.selection,
    assignments: decision.assignments,
    excerpts,
    witnesses,
  };
  if (context.reissue) {
    packet.reissuedFrom = context.reissue;
  }
  return packet;
}

const ticketIdPattern = /^[a-f0-9]{64}$/;

export class HandoffDesk {
  constructor(workspace, observations, seat = null) {
    this.workspace = workspace;
    this.observations = observations;
    this.seat = seat;
    this.packets = new Map();
    // Tickets opened from a downloaded JSON at this seat. They are read-only
    // references; they never share the issuing seat's capture log or packet
    // shelf.
    this.imports = new Map();
  }

  evaluate(selection, runId) {
    const run = runId ? this.observations.get(runId) : null;
    return assess(this.workspace, selection, run);
  }

  issue(selection, runId, meta = {}) {
    const run = runId ? this.observations.get(runId) : null;
    const decision = assess(this.workspace, selection, run);
    if (!decision.allowed) {
      return { decision, receipt: null };
    }
    const reissue = typeof meta.reissue === 'string' && meta.reissue.length
      ? meta.reissue
      : null;
    if (reissue && !ticketIdPattern.test(reissue)) {
      throw new Error('换发所引用的旧票号无效');
    }
    const packet = makePacket(this.workspace, decision, run, {
      seat: this.seat,
      reissue,
    });
    const id = digest(JSON.stringify(packet));
    if (!this.packets.has(id)) {
      if (this.packets.size >= 512) {
        throw new Error('handoff notebook full');
      }
      const receipt = { id, ...packet };
      if (!checkReceipt(this.workspace, receipt).valid) {
        throw new Error('handoff packet failed consistency check');
      }
      this.packets.set(id, receipt);
    }
    return {
      decision,
      receipt: this.pickup(id),
    };
  }

  /**
   * Open a ticket JSON produced at another seat. The digest and every mapped
   * relation are checked against THIS local build. The result never authorizes
   * issuance by itself: reissue still needs a capture recorded in this seat.
   */
  importTicket(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new TypeError('ticket must be a JSON object');
    }
    const verification = checkReceipt(this.workspace, raw);
    const currentBuild = this.workspace.id;
    const buildMatch = raw.build === currentBuild;
    let selection = null;
    let selectionError = null;
    try {
      selection = readSelection(this.workspace, raw.selection);
    } catch (error) {
      selectionError = error.message;
    }
    const id = typeof raw.id === 'string' ? raw.id : null;
    if (id && ticketIdPattern.test(id)) {
      if (this.imports.size >= 64) {
        this.imports.delete(this.imports.keys().next().value);
      }
      this.imports.set(id, structuredClone(raw));
    }
    return {
      ticket: raw,
      ticketId: id,
      verification,
      currentBuild,
      buildMatch,
      seat: this.seat,
      selection,
      selectionError,
      canLocate: buildMatch && !selectionError,
      canReissue: buildMatch && verification.valid && !selectionError,
    };
  }

  pickup(id) {
    const packet = this.packets.get(id);
    if (!packet) {
      throw new Error('handoff was not issued');
    }
    return structuredClone(packet);
  }

  inventory() {
    return [...this.packets.values()].map(packet => ({
      id: packet.id,
      seat: packet.seat ?? null,
      run: packet.run,
      start: packet.selection.start,
      end: packet.selection.end,
      bytes: packet.selection.bytes ?? null,
      owners: [...new Set(packet.assignments.map(item => item.owner))],
      excerpts: packet.excerpts.length,
      reissuedFrom: packet.reissuedFrom ?? null,
    }));
  }
}
