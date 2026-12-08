// Site stats. Off unless the build sets <meta name="vernot-stats">.
// No cookies, no storage, no third party script. Honors Do Not Track and Global Privacy Control.
// Sends only: page path (no query or hash), referrer host, and the events below. Never form fields or messages.
(() => {
  const meta = document.querySelector('meta[name="vernot-stats"]');
  const off = !meta || navigator.doNotTrack === "1" || window.doNotTrack === "1" || navigator.globalPrivacyControl === true;
  const endpoint = meta && meta.content;
  const send = (event, props) => {
    if (off) return;
    const body = JSON.stringify({ event, path: location.pathname, props: props || {} });
    try {
      if (!(navigator.sendBeacon && navigator.sendBeacon(endpoint, new Blob([body], { type: "application/json" })))) {
        fetch(endpoint, { method: "POST", body, headers: { "content-type": "application/json" }, keepalive: true }).catch(() => {});
      }
    } catch {}
  };
  window.vstat = send;
  let ref = "";
  try { const r = document.referrer && new URL(document.referrer); if (r && r.host !== location.host) ref = r.host; } catch {}
  send("pageview", { ref });
})();
