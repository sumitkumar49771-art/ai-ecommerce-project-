// Adds a Show / Hide button inside every password box on the page.
// It only reveals what YOU typed; it cannot show a saved password.
(function () {
  var css =
    ".pw-wrap{position:relative}" +
    ".pw-wrap input{padding-right:64px}" +
    ".pw-toggle{position:absolute;right:8px;top:50%;transform:translateY(-50%);border:0;" +
    "background:transparent;color:#4f46e5;font-size:12px;font-weight:600;cursor:pointer;" +
    "padding:6px 8px;border-radius:6px}" +
    ".pw-toggle:hover{background:rgba(79,70,229,.1)}" +
    "body.dark-mode .pw-toggle{color:#a5b4fc}";
  var st = document.createElement("style");
  st.textContent = css;
  document.head.appendChild(st);

  var inputs = document.querySelectorAll('input[type="password"]');
  Array.prototype.forEach.call(inputs, function (input) {
    var wrap = document.createElement("div");
    wrap.className = "pw-wrap";
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);

    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pw-toggle";
    btn.textContent = "Show";
    btn.setAttribute("aria-label", "Show password");
    btn.addEventListener("click", function () {
      var show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.textContent = show ? "Hide" : "Show";
      btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
    });
    wrap.appendChild(btn);
  });
})();