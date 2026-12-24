// Adds an eye icon button inside every password box on the page.
// It only reveals what YOU typed; it cannot show a saved password.
(function () {
  var css =
    ".pw-wrap{position:relative}" +
    ".pw-wrap input{padding-right:44px;width:100%;box-sizing:border-box}" +
    ".pw-toggle{position:absolute;right:8px;top:50%;transform:translateY(-50%);border:0;" +
    "background:transparent;color:#1f5fbf;line-height:0;cursor:pointer;" +
    "padding:6px;border-radius:6px}" +
    ".pw-toggle:hover{background:rgba(31,95,191,.1)}" +
    "body.dark-mode .pw-toggle{color:#93bbf0}";
  var st = document.createElement("style");
  st.textContent = css;
  document.head.appendChild(st);

  function icon(path) {
    return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>';
  }
  var EYE = icon('<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>');
  var EYE_OFF = icon('<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/><path d="M3 3l18 18"/>');

  var inputs = document.querySelectorAll('input[type="password"]');
  Array.prototype.forEach.call(inputs, function (input) {
    var wrap = document.createElement("div");
    wrap.className = "pw-wrap";
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);

    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pw-toggle";
    btn.innerHTML = EYE;
    btn.setAttribute("aria-label", "Show password");
    btn.addEventListener("click", function () {
      var show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.innerHTML = show ? EYE_OFF : EYE;
      btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
    });
    wrap.appendChild(btn);
  });
})();