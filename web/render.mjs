function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) {
    element.textContent = text;
  }
  if (className) {
    element.className = className;
  }
  return element;
}

function position(value) {
  if (!value) {
    return '—';
  }
  return (value.line + 1) + ':' + (value.column + 1);
}

function extent(start, end) {
  return position(start) + ' → ' + position(end);
}

export function seatShort(seat) {
  return typeof seat === 'string' && seat ? seat.slice(0, 8) : '无席标识';
}

function byteLabel(bytes) {
  if (!bytes || !Number.isSafeInteger(bytes.start) || !Number.isSafeInteger(bytes.end)) {
    return null;
  }
  return bytes.start + ' – ' + bytes.end + ' 字节（' + (bytes.end - bytes.start) + ' 字节）';
}

function badge(text, tone) {
  const element = node('span', text, 'badge badge-' + tone);
  return element;
}

function table(headers, rows) {
  const element = node('table');
  const head = node('thead');
  const header = node('tr');
  for (const label of headers) {
    header.append(node('th', label));
  }
  head.append(header);
  element.append(head);
  const body = node('tbody');
  for (const data of rows) {
    const row = node('tr');
    for (const value of data) {
      const cell = node('td');
      if (value instanceof Node) {
        cell.append(value);
      } else {
        cell.textContent = String(value ?? '—');
      }
      row.append(cell);
    }
    body.append(row);
  }
  element.append(body);
  return element;
}

const reasons = {
  'unmapped': '没有映射锚点',
  'source-content': '源码正文未核实',
  'copy-mismatch': '生成片段与源码不一致',
  'unregistered': '未登记责任区',
  'line-break': '换行缺少来源证据',
  'outside-bundle': '超出构建范围',
  'no-bundle-frame': '无本脚本栈帧',
  'site-region': '现场与登记区不符',
  'unknown-site': '未登记现场',
  'missing-witness': '缺少责任区现场',
};

function reason(code) {
  return reasons[code] ?? code;
}

function button(label, action) {
  const element = node('button', label);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

export function options(select, choices, value, label) {
  const items = choices.map(choice => {
    const item = node('option', label(choice));
    item.value = value(choice);
    return item;
  });
  select.replaceChildren(...items);
}

export function paintBuild(target, entry) {
  const map = entry.map;
  const heading = node('h2', map.file);
  const description = node('p', map.lines + ' 行 · ' + map.mapped + ' 个源锚点 · ' + map.unmapped + ' 个拼装锚点');
  const marks = table(['片段', '输入', '生成区间'], entry.pieces.map(piece => [
    piece.id,
    piece.source || '拼装器',
    extent(piece.start, piece.end),
  ]));
  target.replaceChildren(heading, description, marks);
}

export function paintInspection(target, result) {
  const { bounds, inspection, decision } = result;
  const heading = node('h3', extent(bounds.start, bounds.end));
  const byteText = byteLabel(bounds.bytes);
  const meta = node('p', '已确认 ' + inspection.verified + ' / ' + inspection.units + ' 个 UTF-16 单元'
    + (byteText ? ' · 原字节选区 ' + byteText : ''));
  const regionRows = decision.assignments.map(item => [
    item.region,
    item.owner,
    item.units,
    item.evidence.join(', ') || '待采集',
  ]);
  const children = [heading, meta, table(['责任区', '维护组', '覆盖长度', '现场'], regionRows)];
  if (decision.issues.length) {
    children.push(table(['待处理', '范围'], decision.issues.map(issue => [
      reason(issue.reason),
      issue.region ?? extent(issue.start, issue.end),
    ])));
  }
  const checkout = result.checkout ?? [];
  if (checkout.length) {
    const checkoutDetails = node('details');
    checkoutDetails.open = decision.allowed;
    checkoutDetails.append(node('summary', '签出对应源码 · ' + checkout.length + ' 段'));
    for (const span of checkout) {
      const group = node('details');
      const rangeText = extent(span.start, span.end)
        + ' · 源码字节 ' + byteLabel(span.bytes)?.replace(' 字节（', '（');
      group.append(node('summary', span.source + ' · ' + span.region + ' / ' + span.owner + ' · ' + rangeText));
      group.append(node('pre', span.text));
      checkoutDetails.append(group);
    }
    children.push(checkoutDetails);
  }
  const details = node('details');
  details.append(node('summary', '逐段映射'));
  details.append(table(['生成位置', '源码', '原位置', '区'], inspection.parts.map(part => [
    extent(part.start, part.end),
    part.source ?? reason(part.reason),
    position(part.originalStart),
    part.region ?? '—',
  ])));
  children.push(details);
  target.replaceChildren(...children);
}

export function paintContext(target, context) {
  const { location } = context;
  const heading = node('h3', position(location.start) + ' 的原位置');
  const source = node('p', location.source ?? reason(location.reason));
  const excerpt = node('pre');
  for (const row of context.original) {
    const line = node('div', (row.line + 1) + '  ' + row.text);
    if (row.current) {
      line.className = 'current';
    }
    excerpt.append(line);
  }
  target.replaceChildren(heading, source, excerpt);
}

export function paintRegion(target, value, select) {
  const { region, text, digest, occurrences } = value;
  const title = node('h3', region.title);
  const source = node('p', region.source + ' · ' + region.owner);
  source.title = digest;
  const original = node('pre', text);
  const rows = occurrences.map((item, index) => [
    index + 1,
    extent(item.originalStart, item.originalEnd),
    item.anchors,
    button(extent(item.start, item.end), () => select(item.start, item.end)),
  ]);
  target.replaceChildren(title, source, original, table(['副本', '源码范围', '段数', '选择生成范围'], rows));
}

export function paintCapture(target, run, focus) {
  const header = node('h3', run.id + ' · 席 ' + seatShort(run.seat) + ' · 浏览器现场');
  const duration = (run.finished - run.started).toFixed(2);
  const resource = node('p', '演练 ' + duration + ' ms · 脚本 ' + run.resource.decodedBodySize + ' 字节');
  const details = run.events.map(event => {
    const content = node('details');
    const summary = node('summary', event.label + ' · ' + (reason(event.reason) ?? event.primary.region));
    content.append(summary);
    if (event.frames.length) {
      content.append(table(['函数', '生成位置', '源码', '原位置'], event.frames.map(frame => [
        frame.functionName || '匿名',
        button(position(frame.position), () => focus(frame.position)),
        frame.source ?? reason(frame.reason),
        position(frame.original),
      ])));
    }
    return content;
  });
  target.replaceChildren(header, resource, ...details);
}

export function paintHistory(target, state, open) {
  const rows = state.handoffs.map(item => [
    item.run,
    extent(item.start, item.end),
    item.owners.join('、'),
    button('领取 ' + item.id.slice(0, 8), () => open(item.id)),
  ]);
  if (!rows.length) {
    target.replaceChildren(node('p', '本会话尚未签发交接包。'));
    return;
  }
  target.replaceChildren(table(['采集批', '生成范围', '维护组', '票号'], rows));
}

export function paintPacket(target, packet) {
  const title = node('h3', '已领取 ' + packet.id.slice(0, 12));
  const metaParts = [
    packet.witnesses.length + ' 条现场证据 · ' + packet.excerpts.length + ' 个源码摘录',
    '现场号 ' + (packet.run ?? '—') + ' · 签发席 ' + seatShort(packet.seat),
  ];
  const byteText = byteLabel(packet.selection?.bytes);
  if (byteText) {
    metaParts.push('原字节选区 ' + byteText);
  }
  const summary = node('p', metaParts.join(' · '));
  if (packet.reissuedFrom) {
    const chain = node('p');
    chain.append(badge('换发', 'ok'));
    chain.append(document.createTextNode(' 换发自旧票 ' + packet.reissuedFrom.slice(0, 12)
      + '（旧票现场 ' + (packet.scene?.number ?? packet.run ?? '—') + '，席 '
      + seatShort(packet.scene?.seat ?? packet.seat) + '）'));
    target.replaceChildren(title, summary, chain);
  } else {
    target.replaceChildren(title, summary);
  }
  const save = button('下载交接 JSON', () => {
    const body = new Blob([JSON.stringify(packet, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(body);
    const link = node('a');
    link.href = url;
    link.download = 'atlas-' + packet.id.slice(0, 12) + '.json';
    target.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  target.append(save);
  const items = packet.excerpts.map(item => {
    const group = node('details');
    const sourceBytes = byteLabel(item.sourceBytes);
    group.append(node('summary', item.source + ' · ' + extent(item.start, item.end)
      + (sourceBytes ? ' · ' + sourceBytes : '')));
    group.append(node('pre', item.text));
    return group;
  });
  target.append(...items);
}

function issueCodes(verification) {
  return (verification?.issues ?? []).map(item => item.code).join(', ') || '无';
}

export function paintTicketImport(target, view, actions) {
  const { ticket, verification, currentBuild, buildMatch, canLocate, canReissue } = view;
  const children = [];
  children.push(node('h3', '票 ' + (ticket?.id ? ticket.id.slice(0, 12) : '（无票号）')));
  const badges = node('p');
  badges.append(badge(buildMatch ? '同一构建' : '其他构建', buildMatch ? 'ok' : 'bad'));
  badges.append(document.createTextNode(' 票构建 ' + String(ticket?.build ?? '—').slice(0, 12)
    + ' · 本机当前 ' + String(currentBuild ?? '—').slice(0, 12)));
  children.push(badges);
  children.push(node('p', '票内现场编号 ' + (ticket?.run ?? '—')
    + ' · 签发席 ' + seatShort(ticket?.seat)
    + (ticket?.seat ? '（' + String(ticket.seat).slice(0, 8) + '…）' : '（旧版票不含席标识）')));
  const selectionBytes = ticket?.selection?.bytes;
  if (selectionBytes) {
    children.push(node('p', '原字节选区 ' + byteLabel(selectionBytes)
      + ' · 行列 ' + extent(ticket.selection.start, ticket.selection.end)));
  } else if (ticket?.selection?.start && ticket?.selection?.end) {
    children.push(node('p', '原选区 ' + extent(ticket.selection.start, ticket.selection.end)));
  }
  const check = node('p');
  check.append(badge(verification?.valid ? '票复核通过' : '票复核未过',
    verification?.valid ? 'ok' : 'bad'));
  check.append(document.createTextNode(' 问题：' + issueCodes(verification)));
  children.push(check);

  if (!buildMatch) {
    children.push(node('p', '这张票来自另一构建，本机只可查看票内冻结的源码摘录；不能定位到当前构建，也不能据此换票。', 'view-note view-note-blocked'));
  } else if (!verification?.valid || !canLocate) {
    children.push(node('p', '票内容与本构建的对应关系未通过复核，只供查看，不能据此换票。', 'view-note view-note-blocked'));
  } else {
    children.push(node('p', '同一构建且复核通过：可在本席定位原选区并检查；换发必须先在本席重新采集现场（本席的现场号同样从 r1 起编，但席标识不同）。', 'view-note'));
  }

  const actionsRow = node('div', undefined, 'ticket-actions');
  if (canLocate) {
    actionsRow.append(button('在本席定位原选区', actions.locate));
  }
  if (canReissue) {
    const reissue = button('重新采集现场并换发', actions.reissue);
    reissue.className = 'primary';
    actionsRow.append(reissue);
  }
  children.push(actionsRow);

  const excerpts = ticket?.excerpts ?? [];
  if (excerpts.length) {
    const details = node('details');
    details.open = !buildMatch;
    details.append(node('summary', '票内冻结源码摘录 · ' + excerpts.length + ' 段（查看用）'));
    for (const item of excerpts) {
      const group = node('details');
      group.append(node('summary', item.source + ' · ' + extent(item.start, item.end)));
      group.append(node('pre', item.text));
      details.append(group);
    }
    children.push(details);
  }
  target.replaceChildren(...children);
}
