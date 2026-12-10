import { comparePoints } from '../origin/text.mjs';

/**
 * Collate traced parts into contiguous origin spans. Issuance uses the strict
 * version: every part must carry a copied origin.
 */
export function collateParts(parts) {
  const spans = [];
  for (const part of parts) {
    if (part.reason || !part.originalStart) {
      throw new Error('handoff includes a position without a copied origin');
    }
    const last = spans.at(-1);
    if (last && last.region === part.region && last.source === part.source
        && comparePoints(last.end, part.originalStart) === 0
        && comparePoints(last.generatedEnd, part.start) === 0) {
      last.end = part.originalEnd;
      last.generatedEnd = part.end;
      continue;
    }
    spans.push({
      source: part.source,
      region: part.region,
      owner: part.owner,
      start: part.originalStart,
      end: part.originalEnd,
      generatedStart: part.start,
      generatedEnd: part.end,
    });
  }
  return spans;
}

function augmentSpan(workspace, span) {
  const entry = workspace.catalog.require(span.source);
  const excerpt = workspace.catalog.excerpt(span.source, span.start, span.end);
  const fromUnit = entry.grid.offset(span.start);
  const untilUnit = entry.grid.offset(span.end);
  return {
    ...span,
    text: excerpt.text,
    digest: excerpt.digest,
    bytes: {
      start: entry.bytes.byteAtUnit(fromUnit),
      end: entry.bytes.byteAtUnit(untilUnit),
    },
  };
}

/**
 * Read-only source checkout for an inspected range. Attributed segments are
 * collated into source spans with verbatim text; unattributed body segments
 * are reported as gaps instead of throwing so the page can stop and explain.
 */
export function checkoutSelection(workspace, bounds) {
  const parts = workspace.trace.window(bounds.start, bounds.end);
  const spans = [];
  const gaps = [];
  for (const part of parts) {
    if (part.reason || !part.originalStart) {
      gaps.push({
        reason: part.reason ?? 'without-origin',
        start: part.start,
        end: part.end,
        from: part.from,
        until: part.until,
        units: part.length,
      });
      continue;
    }
    const last = spans.at(-1);
    if (last && last.region === part.region && last.source === part.source
        && comparePoints(last.end, part.originalStart) === 0
        && comparePoints(last.generatedEnd, part.start) === 0) {
      last.end = part.originalEnd;
      last.generatedEnd = part.end;
      continue;
    }
    spans.push({
      source: part.source,
      region: part.region,
      owner: part.owner,
      start: part.originalStart,
      end: part.originalEnd,
      generatedStart: part.start,
      generatedEnd: part.end,
    });
  }
  return {
    spans: spans.map(span => augmentSpan(workspace, span)),
    gaps,
  };
}
