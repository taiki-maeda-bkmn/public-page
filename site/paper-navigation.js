(function () {
  "use strict";
  var link = document.querySelector("[data-peer-language]");
  if (!link) return;
  function keepEdition() {
    var url = new URL(link.href);
    url.hash = document.getElementById(location.hash.slice(1)) ? location.hash : "";
    link.href = url.href;
  }
  keepEdition();
  window.addEventListener("hashchange", keepEdition);
})();
