// Theme before first paint (no dark flash on a light page), shared by every
// page: the saved choice from the user menu toggle (localStorage "fop-theme",
// written by app.js and rail.js), else the system setting. Load it as a plain
// blocking <script> in the <head>, never defer or async, so it runs before the
// body paints. 404.html keeps its own inline copy (GitHub Pages serves it at
// any path, so a relative src would not resolve).
(function () {
  var t = null;
  try { t = localStorage.getItem("fop-theme"); } catch (e) {}
  if (t !== "light" && t !== "dark") t = window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", t);
})();
