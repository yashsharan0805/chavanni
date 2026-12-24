// Sets the saved theme on <html> before the first paint, so a dark theme never flashes white.
// It runs as a plain script in <head> (see theme-boot.plugin.ts), so it stays small and imports
// nothing. The keys and attributes are the ones in store.ts; change them together.
(function () {
  var root = document.documentElement;
  var look = null;
  var mode = null;
  try {
    look = localStorage.getItem("chavanni_look");
    mode = localStorage.getItem("chavanni_theme");
  } catch (e) {
    // Storage is blocked: start with the defaults.
  }
  if (mode !== "light" && mode !== "dark") {
    mode = window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  root.setAttribute("data-look", look || "passbook");
  root.setAttribute("data-theme", mode);
})();
