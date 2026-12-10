import { readPoint } from '../origin/text.mjs';
import { normalizeByteRange } from '../origin/bytes.mjs';

function bytesForUnits(workspace, fromUnit, untilUnit) {
  try {
    return {
      start: workspace.bytes.byteAtUnit(fromUnit),
      end: workspace.bytes.byteAtUnit(untilUnit),
    };
  } catch {
    // A point boundary inside a surrogate pair has no UTF-8 character edge;
    // byte preservation is only guaranteed for character-aligned ranges.
    return null;
  }
}

export function readSelection(workspace, raw) {
  if (!raw || raw.build !== workspace.id) {
    throw new Error('select a window in the current build');
  }
  let start;
  let end;
  let bytes = null;
  const byteRange = normalizeByteRange(raw);
  if (byteRange && (raw.bytes !== undefined || raw.startByte !== undefined
      || raw.byteStart !== undefined || Array.isArray(raw.bytes) || raw.mode === 'bytes')) {
    // Explicit byte input: boundaries are UTF-8 character edges and are
    // converted to the UTF-16 points used by the trace and source map.
    const range = workspace.bytes.interval(byteRange.start, byteRange.end);
    const grid = workspace.trace.grid;
    start = grid.position(range.startUnit);
    end = grid.position(range.endUnit);
    bytes = { start: range.startByte, end: range.endByte };
  } else {
    start = readPoint(raw.start);
    end = readPoint(raw.end);
    const pointRange = workspace.trace.grid.interval(start, end);
    bytes = bytesForUnits(workspace, pointRange.from, pointRange.until);
  }
  const range = workspace.trace.grid.interval(start, end);
  return {
    build: workspace.id,
    start: range.start,
    end: range.end,
    units: range.length,
    bytes,
  };
}

function witnessesByRegion(run) {
  const byRegion = new Map();
  if (!run) {
    return byRegion;
  }
  for (const event of run.events) {
    if (event.reason || !event.primary?.region) {
      continue;
    }
    const region = event.primary.region;
    const events = byRegion.get(region) || [];
    events.push(event.id);
    byRegion.set(region, events);
  }
  return byRegion;
}

function gapIssues(parts) {
  const issues = [];
  for (const part of parts) {
    if (!part.reason) {
      continue;
    }
    const last = issues.at(-1);
    if (last && last.reason === part.reason && last.until === part.from) {
      last.end = part.end;
      last.until = part.until;
      last.units += part.length;
      continue;
    }
    issues.push({
      type: 'coverage',
      reason: part.reason,
      start: part.start,
      end: part.end,
      from: part.from,
      until: part.until,
      units: part.length,
    });
  }
  return issues;
}

export function assess(workspace, selection, run) {
  const bounds = readSelection(workspace, selection);
  if (run && run.build !== bounds.build) {
    throw new Error('capture and selection belong to different builds');
  }
  const coverage = workspace.trace.inspect(bounds.start, bounds.end);
  const witnesses = witnessesByRegion(run);
  const issues = gapIssues(coverage.parts);
  const assignments = [];
  for (const [region, units] of Object.entries(coverage.regions)) {
    const definition = workspace.regions.require(region);
    const evidence = witnesses.get(region) || [];
    assignments.push({
      region,
      owner: definition.owner,
      source: definition.source,
      units,
      evidence: evidence.slice(),
    });
    if (!evidence.length) {
      issues.push({
        type: 'diagnostic',
        reason: 'missing-witness',
        region,
        owner: definition.owner,
      });
    }
  }
  return {
    allowed: issues.length === 0 && assignments.length > 0,
    build: workspace.id,
    run: run?.id ?? null,
    seat: run?.seat ?? null,
    selection: bounds,
    verified: coverage.verified,
    assignments,
    issues,
  };
}
