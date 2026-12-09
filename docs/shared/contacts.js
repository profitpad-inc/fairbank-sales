/* Fairbank: support contacts shown to reps (2026-12-09).
   The one place in the site code that holds an email address, so the
   other scripts (app.js, rail.js, auth.js) hold none. order-placement/app.js
   loads this file itself; no page needs a script tag for it.
   Who is an admin, exec or may act as a rep is not here: that is the
   'roles' row of fairbank_sales_settings, read into the session token. */
window.FB_CONTACTS = {
  // "Please email ..." in error messages (the Eclipse API is down, etc.).
  support: "chris.becher@profitpad.com",
  // The order page's feedback footer: "Send an email to <support> and cc <feedback_cc>".
  feedback_cc: "darrinc@fairbankequipment.com",
};
