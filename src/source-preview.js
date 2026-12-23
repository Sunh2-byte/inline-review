'use strict';

// Each gap before a source line can hold one CodeLens row. A replacement goes
// below its original. Additions sharing the same gap page through that row.
function sourceSlots(edits, lineCount, focus, choices = []) {
  const gaps = new Map();
  const last = lineCount - 1;
  for (const {row} of edits) {
    if (choices[row.index]) continue;
    const anchor = Math.min(last, row.a + (row.old === null ? 0 : 1));
    if (!gaps.has(anchor)) gaps.set(anchor, []);
    gaps.get(anchor).push(row);
  }
  return Array.from(gaps, ([anchor, rows]) => {
    const page = Math.max(0, rows.findIndex(r => r.index === focus));
    const row = rows[page];
    const line = Math.min(last, row.old === null ? rows[0].a : row.a);
    const tools = gaps.has(line) ? anchor : line;
    return {anchor, line, tools, row, rows, page, compact: tools === anchor};
  });
}

// The editor buffer remains the baseline. Resolve a replacement in place,
// without a new row, and keep insertions in the gap they belong to.
function sourcePlan(edits, lineCount, focus, choices) {
  const slots = sourceSlots(edits, lineCount, focus, choices);
  const blocks = blockSlots(slots);
  for (const block of blocks) {
    if (!block.rows.some(row => row.next !== null)) continue;
    const lastOriginal = block.rows.findLast(row => row.old !== null);
    const gap = lastOriginal ? lastOriginal.a + 1 : block.line;
    block.preview = Math.min(lineCount - 1, gap);
    block.end = Math.max(block.end, block.preview);
  }
  const kept = [], insertions = new Map();
  const busy = new Set(blocks.map(block => block.preview));
  for (const {row} of edits) {
    if (choices[row.index] !== 1) continue;
    if (row.old !== null) { kept.push(row); continue; }
    const anchor = Math.min(lineCount - 1, row.a);
    if (!insertions.has(anchor)) insertions.set(anchor, []);
    insertions.get(anchor).push(row);
  }
  const gaps = [];
  for (const [anchor, rows] of insertions) {
    // Never cover another suggestion or its actions.
    if (!busy.has(anchor)) gaps.push({anchor, rows});
  }
  return {slots, blocks, kept, gaps};
}

// Live mode uses the on-disk lines as its coordinate system. Undo of an
// insertion or deletion moves all later rows. Stable indices never move.
function writtenPlan(rows,lineCount,focus,choices){
  const grouped=new Map(),locations=[];
  let line=0;
  for(const row of rows){
    if(row.same!==undefined){line++;continue}
    const anchor=Math.min(line,lineCount-1);
    const choice=choices[row.index];
    locations[row.index]=anchor;
    if(!choice){
      if(!grouped.has(anchor))grouped.set(anchor,[]);
      grouped.get(anchor).push(row);
    }
    if((choice===-1?row.old:row.next)!==null)line++;
  }
  const slots=Array.from(grouped,([anchor,rows])=>{
    const page=Math.max(0,rows.findIndex(r=>r.index===focus));
    const row=rows[page];
    const tools=row.old!==null&&anchor+1<lineCount&&!grouped.has(anchor+1)?anchor+1:anchor;
    return {line:anchor,anchor,row,rows,page,tools,compact:tools===anchor&&row.old!==null};
  });
  const blocks = blockSlots(slots);
  for (const block of blocks) {
    if (block.rows.some(row => row.old !== null)) block.preview = block.line;
    const lastAddition = block.rows.findLast(row => row.next !== null);
    block.end = lastAddition ? locations[lastAddition.index] : block.line;
  }
  return {slots,blocks,gaps:[],locations};
}

// A group owns its source extent and all of its changed rows.
function blockSlots(slots) {
  const blocks = new Map();
  for (const slot of slots) {
    for (const row of slot.rows) {
      const block = blocks.get(row.group);
      if (block) {
        block.line = Math.min(block.line, slot.line);
        block.end = Math.max(block.end, slot.end ?? slot.line);
        block.rows.push(row);
      } else {
        blocks.set(row.group, {row, rows: [row], line: slot.line, end: slot.end ?? slot.line});
      }
    }
  }
  return Array.from(blocks.values());
}

// CodeLens is displayed before an existing line. At EOF or next to a
// preview that occupies the same gap, append action links to the last line.
function placeBlockActions(blocks, lineCount, previewLines) {
  const occupied = new Set(previewLines);
  return blocks.map(block => {
    const below = block.end + 1;
    if (below < lineCount && !occupied.has(below)) {
      occupied.add(below);
      return {...block, tools: below, inline: false};
    }
    return {...block, tools: Math.min(block.end, lineCount - 1), inline: true};
  });
}

function metrics(cfg, platform = process.platform) {
  const size = cfg.get('fontSize') || 13;
  const raw = cfg.get('lineHeight') || (platform === 'darwin' ? 1.5 : 1.35);
  const height = Math.max(8, Math.round(raw < 8 ? raw * size : raw));
  const custom = cfg.get('codeLensFontSize');
  const lens = custom >= 5 ? custom : Math.floor(size * 0.9);
  const space = Math.floor(lens * Math.max(1.3, height / size));
  // Inline images align at the text baseline. Leave the source row clear.
  const baseline = Math.round((height + size * 0.67) / 2);
  const font = Math.min(size, Math.floor(space / 1.18));
  const family = String(cfg.get('fontFamily') || 'monospace').replace(/[^\p{L}\d '",_-]/gu, '');
  return {space, baseline, font, family, lens, size};
}

const xml = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
function visible(s, tabSize) {
  let col = 0;
  return s.replace(/\r?\n$/, '').replace(/[\s\S]/gu, ch => {
    if (ch === '\t') {
      const count = tabSize - (col % tabSize);
      col += count;
      return ' '.repeat(count);
    }
    col++;
    return /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(ch)
      ? '\\u' + ch.codePointAt(0).toString(16).padStart(4, '0') : ch;
  });
}
function caption(row, tabSize = 4) {
  if (row.next === null) return '删除此行';
  const text = visible(row.next, tabSize);
  if (row.old !== null && visible(row.old, tabSize) === text) {
    const end = s => s.endsWith('\r\n') ? 'CRLF' : s.endsWith('\n') ? 'LF' : '无换行';
    return text + '   [' + end(row.old) + ' → ' + end(row.next) + ']';
  }
  return text || '↵';
}
function indentation(text, tabSize) {
  return visible(text.match(/^[ \t]*/)[0], tabSize).length;
}

// Leave the shared prefix in VS Code's text layer so the editor still draws
// indentation, guides and syntax tokens. CSS collapses spaces in a decoration.
function replacement(old, next, tabSize) {
  const text = next.replace(/\r?\n$/, '');
  let start = 0;
  while (start < old.length && old[start] === text[start]) start++;
  if (/[\uDC00-\uDFFF]/.test(text[start] || '')) start--;
  // Do not anchor a suffix after a control character or inside a tab.
  const firstControl = text.search(/[\u0000-\u0008\u000a-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u);
  if (firstControl >= 0) start = Math.min(start, firstControl);
  const prefix = text.slice(0,start);
  const label = visible(text,tabSize).slice(visible(prefix,tabSize).length).replace(/ /g,'\u00a0');
  const comment = /^\s*(?:\/\/|\/\*|\* |# |-- )/.test(text);
  const quoted = /(?:^|[^\\])"[^"]*$/.test(prefix) && (prefix.match(/"/g)||[]).length%2===1;
  return {start,label,kind:comment?'comment':quoted?'string':'plain'};
}

// The data URI is a local, inert decoration, never inserted into the buffer.
// Keep the unmodified text in the hover and the full-file view for long lines.
function previewImage(slot, m, {choice, light, tabSize, indent, original=false}) {
  const {space, baseline, font, lens, size, family} = m;
  const width = 2560, height = space + baseline;
  const text = original?visible(slot.row.old,tabSize)||'↵':caption(slot.row, tabSize);
  const sample = text.length > 360 ? text.slice(0, 358) + ' …' : text;
  const left = slot.compact ? Math.ceil(indent * size * .65 + lens * (slot.rows.length > 1 ? 18 : 11)) : 0;
  const bg = original?(light?'#ffe1e1':'#492929'):choice ? 'none' : (light ? '#dcf4df' : '#293e2a');
  const fg = original?(light?'#851a17':'#efb2aa'):choice ? (light ? '#333333' : '#d4d4d4') : (light ? '#17552c' : '#b5e7b7');
  const y = Math.round((space + font * .67) / 2);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'">'+
    '<rect width="'+width+'" height="'+space+'" fill="'+bg+'"/>'+
    '<text xml:space="preserve" x="'+left+'" y="'+y+'" fill="'+fg+'" font-size="'+font+
    '" font-family="'+xml(family)+'">'+xml(sample)+'</text></svg>';
  return {uri:'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'),
    width:width+'px', margin:'-'+height+'px -'+width+'px 0 0'};
}
module.exports={sourceSlots,sourcePlan,writtenPlan,blockSlots,placeBlockActions,metrics,caption,indentation,previewImage,visible,replacement};
