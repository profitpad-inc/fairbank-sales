#!/usr/bin/env node
// lib-sync.js (2026-12-10 (on request): one shared source for the helpers that
// many flows copy; no sub-workflows, they add an execution hop per request).
//
// The shared text lives in n8n-flows/lib/:
//   phones.js    -> Code nodes:     // <lib:phones>   ...  // </lib:phones>
//   session.js   -> Code nodes:     // <lib:session>  ...  // </lib:session>
//   order-id.js  -> Code nodes:     // <lib:order-id> ...  // </lib:order-id>
//   owners.sql   -> Postgres nodes: -- <lib:owners>   ...  -- </lib:owners>
// Everything between a pair of marker lines is a copy of the lib file (minus
// its "<node-only>" part). Never edit inside the markers in n8n: edit the lib
// file, then use "ops" to get the update for each flow.
//
// Usage (node, no packages):
//   node n8n-flows/tools/lib-sync.js check <workflow.json | folder> ...
//     Lists every marker block (ok or drift) and every helper copied without
//     markers (same text as lib, or different). Exit code 1 on any drift.
//   node n8n-flows/tools/lib-sync.js ops <workflow.json> [versionName]
//     Prints { workflowId, versionName, operations } for update_workflow:
//     one setNodeParameter per node whose marker blocks differ from lib/.
//     Nothing to change prints operations: [].
//   node n8n-flows/tools/lib-sync.js show <lib name>
//     Prints a lib block with its markers, ready to paste into a node.
// Input: a workflow JSON, as tools/pull.py writes it to n8n-flows/live/, an
// n8n export, or a saved get_workflow_details answer ({ workflow: {...} }).
// Read-only: it never talks to n8n.
'use strict';
const fs = require('fs');
const path = require('path');

const LIB_DIR = path.join(__dirname, '..', 'lib');
const LIBS = {
  phones: { file: 'phones.js', kind: 'js' },
  session: { file: 'session.js', kind: 'js' },
  'order-id': { file: 'order-id.js', kind: 'js' },
  owners: { file: 'owners.sql', kind: 'sql' },
};

// A lib file's text for a node: without the <node-only> part, no trailing
// blank lines.
function libText(name) {
  const l = LIBS[name];
  if (!l) throw new Error('unknown lib "' + name + '" (have: ' + Object.keys(LIBS).join(', ') + ')');
  const raw = fs.readFileSync(path.join(LIB_DIR, l.file), 'utf8');
  return raw.replace(/\n?\/\/ <node-only>[\s\S]*?\/\/ <\/node-only>\n?/, '\n').replace(/\s+$/, '');
}

// Top-level "function name(...) {...}" declarations of a JS lib, by name.
function libFunctions(name) {
  const out = {};
  const re = /^function (\w+)\([^]*?^\}$/gm;
  let m;
  while ((m = re.exec(libText(name)))) out[m[1]] = m[0];
  return out;
}

function block(name) {
  const c = LIBS[name].kind === 'sql' ? '--' : '//';
  return c + ' <lib:' + name + '>\n' + libText(name) + '\n' + c + ' </lib:' + name + '>';
}

function readWorkflow(file) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const w = j.workflow && j.workflow.nodes ? j.workflow : j;
  if (!Array.isArray(w.nodes)) throw new Error(file + ': no nodes');
  return w;
}

// The text a node keeps helpers in, with its parameter path.
function nodeTexts(n) {
  const p = n.parameters || {};
  const out = [];
  if (typeof p.jsCode === 'string') out.push({ path: '/jsCode', text: p.jsCode, kind: 'js' });
  if (typeof p.query === 'string') out.push({ path: '/query', text: p.query, kind: 'sql' });
  return out;
}

// Marker blocks in a text: { name, start, end, inner, indent }.
function findBlocks(text, kind) {
  const c = kind === 'sql' ? '--' : '\\/\\/';
  const re = new RegExp('^([ \\t]*)' + c + ' <lib:([\\w-]+)>[^\\n]*\\n([\\s\\S]*?)^[ \\t]*' + c + ' <\\/lib:\\2>[^\\n]*$', 'gm');
  const out = [];
  let m;
  while ((m = re.exec(text))) out.push({ name: m[2], start: m.index, end: m.index + m[0].length, inner: m[3].replace(/\s+$/, ''), indent: m[1] });
  return out;
}

// The same text with every block replaced by the lib's current text.
function syncText(text, kind) {
  let out = '';
  let at = 0;
  for (const b of findBlocks(text, kind)) {
    if (!LIBS[b.name] || LIBS[b.name].kind !== kind) continue;
    const c = kind === 'sql' ? '--' : '//';
    out += text.slice(at, b.start) + b.indent + c + ' <lib:' + b.name + '>\n' + libText(b.name) + '\n' + b.indent + c + ' </lib:' + b.name + '>';
    at = b.end;
  }
  return out + text.slice(at);
}

function firstDiff(a, b) {
  const x = a.split('\n');
  const y = b.split('\n');
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] !== y[i]) return 'line ' + (i + 1) + ': node "' + (x[i] === undefined ? '(end)' : x[i].trim().slice(0, 90)) + '" vs lib "' + (y[i] === undefined ? '(end)' : y[i].trim().slice(0, 90)) + '"';
  }
  return '';
}

// Helpers copied without markers: function declarations (compared with the
// lib's text) and "const name = (" arrow copies (listed, not compared).
function looseCopies(text, blocks) {
  const inBlock = (i) => blocks.some((b) => i >= b.start && i < b.end);
  const out = [];
  for (const lib of Object.keys(LIBS)) {
    if (LIBS[lib].kind !== 'js') continue;
    const fns = libFunctions(lib);
    for (const fn of Object.keys(fns)) {
      const decl = new RegExp('^[ \\t]*function ' + fn + '\\([^]*?^[ \\t]*\\}$', 'gm');
      let m;
      while ((m = decl.exec(text))) {
        if (inBlock(m.index)) continue;
        const same = m[0].replace(/^[ \t]+/gm, '') === fns[fn].replace(/^[ \t]+/gm, '');
        out.push({ lib, fn, form: 'function', same });
      }
      const arrow = new RegExp('^[ \\t]*(?:const|let|var) ' + fn + ' = ', 'gm');
      while ((m = arrow.exec(text))) if (!inBlock(m.index)) out.push({ lib, fn, form: 'arrow', same: null });
    }
  }
  return out;
}

function check(files) {
  let drift = 0;
  for (const file of files) {
    const w = readWorkflow(file);
    const head = (w.name || path.basename(file)) + (w.id ? ' (' + w.id + ')' : '');
    const lines = [];
    for (const n of w.nodes) {
      if (n.type === 'n8n-nodes-base.jwt' && (n.parameters || {}).operation === 'verify') lines.push('  token  ' + n.name + ': JWT verify node (a second token check; the Webhook\'s jwtAuth already verified it)');
      for (const t of nodeTexts(n)) {
        const blocks = findBlocks(t.text, t.kind);
        for (const b of blocks) {
          if (!LIBS[b.name]) { lines.push('  ' + n.name + ': unknown lib block ' + b.name); drift++; continue; }
          const want = libText(b.name);
          const got = b.inner.split('\n').map((l) => (l.startsWith(b.indent) ? l.slice(b.indent.length) : l)).join('\n');
          if (got === want) lines.push('  ok     ' + n.name + ' <lib:' + b.name + '>');
          else { drift++; lines.push('  DRIFT  ' + n.name + ' <lib:' + b.name + '>: ' + firstDiff(got, want)); }
        }
        if (t.kind === 'js') {
          for (const c of looseCopies(t.text, blocks)) {
            lines.push('  copy   ' + n.name + ': ' + c.fn + ' (' + c.form + ', no markers' +
              (c.same === true ? ', same text as lib/' + LIBS[c.lib].file : c.same === false ? ', DIFFERS from lib/' + LIBS[c.lib].file : '') + ')');
          }
        }
        if (t.kind === 'js' && !blocks.some((b) => b.name === 'session') && /jwtPayload|\$\('(Read token|Verify session)'\)/.test(t.text)) {
          lines.push('  copy   ' + n.name + ': session check without markers (compare with lib/session.js)');
        }
        if (t.kind === 'sql' && !blocks.length && /hs_users \w+ JOIN hs_owners/.test(t.text)) {
          lines.push('  copy   ' + n.name + ': hs_users / hs_owners owner lookup without markers (compare with lib/owners.sql)');
        }
      }
    }
    if (lines.length) console.log(head + '\n' + lines.join('\n'));
  }
  return drift;
}

function ops(file, versionName) {
  const w = readWorkflow(file);
  const operations = [];
  for (const n of w.nodes) {
    for (const t of nodeTexts(n)) {
      if (!findBlocks(t.text, t.kind).length) continue;
      const next = syncText(t.text, t.kind);
      if (next !== t.text) operations.push({ type: 'setNodeParameter', nodeName: n.name, path: t.path, value: next });
    }
  }
  return { workflowId: w.id || '', versionName: versionName || 'Shared helpers from n8n-flows/lib', operations };
}

function expand(args) {
  const out = [];
  for (const a of args) {
    if (fs.statSync(a).isDirectory()) {
      for (const f of fs.readdirSync(a).sort()) if (f.endsWith('.json') && !f.endsWith('.ops.json')) out.push(path.join(a, f));
    } else out.push(a);
  }
  return out;
}

if (require.main === module) {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === 'check' && rest.length) {
    const d = check(expand(rest));
    console.log(d ? d + ' block(s) differ from lib/. Run "ops" for each flow.' : 'No drift in marker blocks.');
    process.exit(d ? 1 : 0);
  } else if (mode === 'ops' && rest.length) {
    console.log(JSON.stringify(ops(rest[0], rest[1]), null, 2));
  } else if (mode === 'show' && rest.length) {
    console.log(block(rest[0]));
  } else {
    console.error('usage: lib-sync.js check <workflow.json|folder> ... | ops <workflow.json> [versionName] | show <' + Object.keys(LIBS).join('|') + '>');
    process.exit(2);
  }
}

module.exports = { LIBS, libText, libFunctions, block, findBlocks, syncText, check, ops };
