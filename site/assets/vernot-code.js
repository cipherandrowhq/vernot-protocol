/* One code field for every place VERNOT asks for an authenticator code: sign in, settings and approvals.
   It draws six boxes over one real input, so autofill, paste, password managers and screen readers work as usual.

   const field = VernotCode.mount(input, { submit });
     submit(code)   returns a promise. Resolve: the boxes turn green. Reject: the field shakes, empties and takes focus again.
     done(result)   optional: runs once that has been seen, so the page moves on after it.
     onstate(state) optional: "busy", "ok" or "" (ready), for the button beside it.
   field.run()      checks now (a form's submit); returns false when the code is not complete.
   field.mode("recovery" | "code")  a recovery code is 10 letters and numbers, so it uses a plain field and never sends itself. */
(() => {
  const LEN = 6, still = matchMedia("(prefers-reduced-motion:reduce)");
  // Long enough to see it was right before the page moves on; no wait with reduced motion.
  const settle = () => new Promise((go) => setTimeout(go, still.matches ? 0 : 420));
  function mount(input, { submit, done, onstate } = {}) {
    const box = document.createElement("div"), cells = document.createElement("div");
    box.className = "vcode"; cells.className = "vcode-cells"; cells.setAttribute("aria-hidden", "true");
    cells.innerHTML = "<i></i>".repeat(LEN);
    input.replaceWith(box); box.append(cells, input);
    let mode = "code", state = "";
    const set = (s) => { state = s; box.dataset.state = s; input.readOnly = s === "busy" || s === "ok"; onstate?.(s === "bad" ? "" : s); };
    const draw = () => {
      if (mode !== "code") return;
      const on = document.activeElement === input && !input.readOnly;
      [...cells.children].forEach((c, i) => { c.textContent = input.value[i] ?? ""; c.className = (i < input.value.length ? "full" : "") + (on && i === Math.min(input.value.length, LEN - 1) ? " at" : ""); });
    };
    const tidy = () => {
      if (mode === "code") input.value = input.value.replace(/\D/g, "").slice(0, LEN);
      else {
        // Rewriting the text would send the caret to the end, so put it back after the same letter.
        const bare = (t) => t.replace(/[^a-z2-7]/gi, "").toLowerCase(), before = bare(input.value.slice(0, input.selectionStart ?? undefined)).length;
        const v = bare(input.value).slice(0, 10), next = v.length > 5 ? `${v.slice(0, 5)}-${v.slice(5)}` : v;
        if (next !== input.value) { input.value = next; const at = Math.min(next.length, before > 5 ? before + 1 : before); input.setSelectionRange(at, at); }
      }
      if (state === "bad") set("");
      draw();
    };
    const whole = () => (mode === "code" ? /^\d{6}$/ : /^[a-z2-7]{5}-[a-z2-7]{5}$/).test(input.value);
    const no = () => { box.classList.remove("no"); void box.offsetWidth; box.classList.add("no"); };
    async function run() {
      if (state === "busy" || state === "ok") return true;
      if (!whole()) { no(); input.focus(); return false; }
      input.removeAttribute("aria-invalid"); set("busy"); draw();
      try {
        const r = await submit(input.value);
        if (box.isConnected) { set("ok"); draw(); await settle(); }
        done?.(r);
      } catch {
        if (!box.isConnected) return true;
        set("bad"); no(); input.setAttribute("aria-invalid", "true");
        if (mode === "code") input.value = "";
        input.focus({ preventScroll: true }); if (mode !== "code") input.select();
        draw();
      }
      return true;
    }
    // The caret stays at the end: the boxes fill from the left.
    const end = () => { if (mode === "code") input.setSelectionRange(input.value.length, input.value.length); draw(); };
    input.addEventListener("input", () => { tidy(); if (mode === "code" && whole()) run(); });
    // A pasted "123 456" is longer than the field allows, so read it whole before the browser cuts it.
    input.addEventListener("paste", (e) => { const t = e.clipboardData?.getData("text"); if (!t || input.readOnly) return; e.preventDefault(); input.value = t; tidy(); if (mode === "code" && whole()) run(); });
    for (const ev of ["focus", "click", "keyup"]) input.addEventListener(ev, end);
    input.addEventListener("blur", draw);
    function setMode(m) {
      mode = m; box.dataset.mode = m; input.value = ""; set("");
      const code = m === "code";
      Object.assign(input, { inputMode: code ? "numeric" : "text", maxLength: code ? LEN : 11, autocomplete: code ? "one-time-code" : "off", placeholder: code ? "" : "abcde-23456" });
      input.pattern = code ? "[0-9]{6}" : "[A-Za-z2-7]{5}-?[A-Za-z2-7]{5}";
      input.setAttribute("autocapitalize", "off"); input.setAttribute("spellcheck", "false"); input.setAttribute("autocorrect", "off");
      draw();
    }
    setMode("code");
    return { run, mode: setMode, get state() { return state; }, input, box };
  }
  window.VernotCode = { mount };
})();
