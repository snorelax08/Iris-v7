'use strict';
// RFC 4180 CSV reader for evaluation/iris_queries.csv (no dependency). Shared by the
// eval harness and the Phase 5 discovery test.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows;
  return body
    .filter((r) => r.length > 1)
    .map((r) => {
      if (r.length !== header.length) throw new Error(`CSV row has ${r.length} fields, expected ${header.length}: ${r.join(',')}`);
      return Object.fromEntries(header.map((h, i) => [h, r[i]]));
    });
}

module.exports = { parseCsv };
