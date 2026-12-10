// Shared order id parser, copied from n8n-flows/lib/order-id.js (2026-12-10 (on request)).
// Do not edit a copy inside a Code node: edit lib/order-id.js, then run
// node n8n-flows/tools/lib-sync.js ops <workflow.json> (see lib/README.md).
// "S2735877.0001", "s2735877.1", "2735877" (generation 1) to
// { oid: "S2735877", genId: "1", eSorderId: "S2735877.0001" }; null when it
// is not an order id. Same rule as the 4 copies in update-po, update-bid,
// cancel-order and pick-up-now (Validate), which were identical on 2026-12-10.
function parseId(raw) {
  const m = String(raw || '').trim().toUpperCase().match(/^S?(\d+)(?:\.(\d{1,4}))?$/);
  if (!m) return null;
  const oid = 'S' + m[1];
  const genId = String(Number(m[2] || 1));
  return { oid, genId, eSorderId: oid + '.' + genId.padStart(4, '0') };
}

// <node-only> (lib-sync.js leaves this part out of Code nodes)
if (typeof module !== 'undefined') module.exports = { parseId };
// </node-only>
