# Gmail-style email threads in a web panel

How the Fairbank Sales tool's Emails tab was made to look and behave like the iOS Gmail app: threads in the list, a stack of message cards when a thread is open, a "to ... ⌄" caret for the addresses, and "•••" for quoted text. Written so the same approach can be lifted into the CRM.

Plain JavaScript and CSS, no framework, no new libraries, no backend changes.

## What the user sees

**List**
- One row per thread, not per email. The row shows the newest email's subject, date, direction and preview.
- A small count badge after the subject when the thread has more than one email.
- The second line lists everyone who wrote in the thread, oldest first ("Andy Norman, Dave Cox").
- A thread of one looks exactly like the old single-email row.

**Open thread**
- The subject once at the top, with the count.
- One card per email, oldest at the top, newest at the bottom (Gmail's order).
- The email that was clicked (the newest) is expanded. The others are collapsed to a coloured initial avatar, the sender, the date and a one-line preview. Tap one to expand it, tap its sender line to collapse it.
- More than 4 emails: the first card, an "N older messages" bar, then the last two. Tapping the bar shows the rest.
- An expanded card shows "to Dave, Kim ⌄". The caret opens a box with From, To, Cc (each person's name and address on their own line), Date and Rep. The arrow flips up while it is open.
- Quoted replies are hidden behind a small "•••" pill, like Gmail's "show trimmed content".

## The data problem: no thread id

The emails come from HubSpot's logged email engagements. They carry no thread or conversation id, and the Outlook sync table does not keep one either. So the thread is worked out on the client.

**Rule:** two emails are in the same thread when their subjects match after:
- removing any number of leading reply or forward prefixes: `Re:`, `Fw:`, `Fwd:` (plus `AW`, `WG`, `TR`, `SV`, `VS` for other languages, and `Re[2]:` forms),
- removing leading bracket tags like `[EXTERNAL]`,
- lowercasing and collapsing whitespace.

An email with an empty subject is its own thread.

```js
function threadKey(e) {
  var s = String(e.subject || "").toLowerCase();
  var prev;
  do {
    prev = s;
    s = s.replace(/^\s*(?:(?:re|fw|fwd|aw|wg|tr|sv|vs)(?:\[\d+\])?\s*:\s*|\[[^\]]*\]\s*)/, "");
  } while (s !== prev);
  s = s.replace(/\s+/g, " ").trim();
  return s ? "s:" + s : "id:" + e.id;
}

// The list arrives newest first, so threads come out newest first and
// each thread's emails stay newest first.
function threads(emails) {
  var map = {}, out = [];
  emails.forEach(function (e) {
    var k = threadKey(e);
    if (!map[k]) { map[k] = { key: k, emails: [] }; out.push(map[k]); }
    map[k].emails.push(e);
  });
  return out;
}
```

**Known limits** (worth knowing before reusing it):
- Two unrelated emails with the same plain subject (say "Order") become one thread.
- Only the emails already loaded are grouped. The list loads 25 at a time, so an older reply joins its thread after "Load more".
- If the CRM's data has a real thread id (Gmail `threadId`, Graph `conversationId`, or `In-Reply-To` / `References` headers), use that instead and keep everything else the same.

## Loading bodies

The list only has subject, people, date and a preview. Each card loads its own body when it is expanded, through one fetch helper that:
- keeps each body in memory for the page's life,
- shares one request when the same email is asked for twice at once,
- asks again after 45 minutes for emails with attachments, because the HubSpot Files links expire after an hour.

```js
var bodies = {}, inflight = {};
function fetchEmail(id) {
  var kept = bodies[id];
  if (kept && !(kept.attachments.length && Date.now() - kept._at > 45 * 60 * 1000)) return Promise.resolve(kept);
  if (inflight[id]) return inflight[id];
  inflight[id] = getJson(EMAILS_API, { email_id: id }).then(function (d) {
    delete inflight[id];
    d.email._at = Date.now();
    return (bodies[id] = d.email);
  }, function (err) { delete inflight[id]; throw err; });
  return inflight[id];
}
```

If the thread is opened from a shared link and the email is not in the loaded list, the email is fetched first, then its thread mates are taken from whatever is loaded.

## Hiding the quoted reply ("•••")

Every reply carries the whole earlier conversation under it. Gmail hides it. Here the body is parsed with `DOMParser` (inert: no scripts run, nothing loads), and everything from the first quote marker to the end of the document is removed.

Markers, in the order of the clients that write them:

| Client | Marker |
|---|---|
| Outlook on the web | `#appendonsend`, `#divRplyFwdMsg` |
| New Outlook | `#mail-editor-reference-message-container` |
| Gmail | `div.gmail_quote` |
| Apple Mail, Thunderbird | `blockquote[type="cite"]`, `.moz-cite-prefix` |
| Yahoo | `.yahoo_quoted` |
| Outlook desktop | a `div` with a `border-top` style whose text starts with "From:" |
| Anything | a short element starting "-----Original Message-----" |

The earliest marker in document order wins. A cut is "everything after this node, at every level up to `<body>`", which handles markers nested inside wrapper divs:

```js
function cutQuote(doc) {
  var b = doc.body, cands = [];
  var q = b.querySelector('#appendonsend, #divRplyFwdMsg, #mail-editor-reference-message-container, ' +
    'div.gmail_quote, blockquote[type="cite"], .moz-cite-prefix, .yahoo_quoted');
  if (q) cands.push(q);
  // ...plus the Outlook desktop border-top "From:" div and "Original Message" line
  if (!cands.length) return false;
  var node = cands.reduce(function (a, c) {
    return a.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING ? c : a;
  });
  var prev = node.previousElementSibling;
  if (prev && prev.tagName === "HR") prev.remove();   // Outlook's divider line
  for (var n = node; n && n !== b; n = n.parentNode) {
    while (n.nextSibling) n.parentNode.removeChild(n.nextSibling);
  }
  node.remove();
  return true;
}
```

Safety rule: if nothing is left after the cut (no text and no picture), the whole body is shown and there is no "•••". Plain-text emails get the same treatment with a regex on "-----Original Message-----", "From: ... Sent:" or "On ... wrote:".

## Showing the body safely

Each expanded card renders its body in a sandboxed `iframe` via `srcdoc`:
- `sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"`: no scripts. `allow-same-origin` is only there so the page can read the height.
- A CSP meta tag inside the frame: `default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; font-src https: data:`.
- `<base target="_blank">` so links open in a new tab.
- A white background, because emails are written for a white page, even in dark mode.
- The frame is sized to its content on load, and again as each picture loads.

Inline pictures from Outlook (signature logos, pasted screenshots) are not synced, so their `<img>` tags have no `src` or a `cid:` link. They are removed and counted, and a note under the header says how many were left out.

## Interaction details

- **State per open thread** lives on the pane element (`box._mt`): which cards are open, which have the caret open, which show quoted text, and any per-card error. A `data-mt` attribute marks the pane so a click handler can find it with `closest("[data-mt]")`.
- **Card toggles** repaint just that one card (`outerHTML`), then fill its iframe.
- **The caret does not repaint.** It only flips `hidden` on the details box and the arrow's class, so the body iframe is not reloaded.
- **Stale answers are ignored.** Every open passes an `alive()` check (request sequence number, same customer or contact, same email still open), so a slow fetch never paints over something newer.
- **Click routing** uses `data-action` names (`mail-msg`, `mail-who`, `mail-quote`, `mail-older`) handled by one function that both panels call.
- Real buttons everywhere, `aria-expanded` on the toggles, and a gold `:focus-visible` outline.

## Styling

All colours come from the app's existing theme tokens, so dark and light mode both work without extra rules.

| Piece | Look |
|---|---|
| Card | 1px line border, 14px radius, surface background |
| Avatar | 36px circle, first letter or digit of the sender, `hsl(hash(name) % 360, 45%, 42%)` so each person keeps their colour |
| Collapsed card | flex row: avatar, then name + date on one line, preview under it, all ellipsized |
| Expanded header | 2-column grid: avatar spanning two rows; sender line (click collapses) and the "to ... ⌄" button under it |
| Caret | Lucide `chevron-down`, rotated 180° while open |
| Details box | 2-column `dl` grid, chip background, name in the strong text colour, address muted |
| "•••" | small pill, 20px high |
| "N older messages" | centred pill sitting on a dashed line across the thread |
| List count badge | small rounded pill after the subject; the date is pushed right with `margin-left: auto` |

## How it was checked

- The page loads with no console errors.
- The real panel needs a HubSpot sign-in, so a throwaway test page took the new functions straight out of `app.js`, fed them 6 sample emails (mixed `RE:`, `Re: [EXTERNAL]` and plain subjects, one with an Outlook-web quoted reply), and used the real stylesheet.
- At phone width, in dark and light mode: grouping and badge, folded older messages, the caret's details box, "•••" bringing the quote back, and expanding a collapsed card (body loads).
- Not yet checked against real HubSpot emails in the signed-in panel.

## Porting it to the CRM

1. Use a real thread id if the CRM's email source has one; otherwise copy `threadKey()` and `threads()`.
2. Change the list renderer to take a thread and add the badge and sender line.
3. Replace the single-email reader with the card stack. Keep the per-card lazy fetch and the `alive()` guard.
4. Copy the quote cutter and the sandboxed iframe as they are; neither depends on Fairbank.
5. Map the CSS to the CRM's theme tokens (border, surface, muted text, strong text, accent for focus).

In this repo the code is in `docs/order-placement/app.js` inside `cuPanelKit()` (`mailThreadKey`, `mailThreads`, `mailRowHtml`, `mailReadThread`, `mailPaintThread`, `mailCardHtml`, `mailMetaHtml`, `mailFetch`, `mailBodyParts`, `mailCutQuote`, `mailTextTrim`, `mailFrame`, `mailThreadClick`), and the styles are the `.fcu-msg*` and `.fcu-mail__count` rules in `docs/order-placement/styles.css`.
