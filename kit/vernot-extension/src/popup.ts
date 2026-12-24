// SPDX-License-Identifier: Apache-2.0
import { browserKey, saveProof, signPage, signedAt, type Page } from "./core";
import { $, download, host, show, store, when } from "./ui";

/** Runs inside the page: its text as shown, and what is selected. */
function read(): { title: string; url: string; all: string; selected: string } {
  const main = document.querySelector<HTMLElement>("main, [role=main]");
  const body = document.body?.innerText ?? "";
  const text = main?.innerText.trim() ? main.innerText : body;
  return { title: document.title, url: location.href, all: text, selected: String(getSelection() ?? "") };
}

async function start(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let seen: ReturnType<typeof read> | undefined;
  try { seen = (await chrome.scripting.executeScript({ target: { tabId: tab.id! }, func: read }))[0]?.result as typeof seen; } catch { /* the browser's own pages can't be read */ }
  if (!seen || !seen.all.trim()) return show("blocked");

  const s = seen, sel = $<HTMLInputElement>("sel"), whole = $<HTMLInputElement>("whole");
  $("title").textContent = s.title || host(s.url);
  $("host").textContent = host(s.url);
  sel.disabled = !s.selected.trim();
  (sel.disabled ? whole : sel).checked = true;
  const text = () => (sel.checked ? s.selected : s.all);
  const preview = () => {
    const t = text();
    $("preview").textContent = t.trim().slice(0, 600);
    $("count").textContent = `${t.length.toLocaleString()} characters`;
  };
  sel.onchange = whole.onchange = preview;
  preview();
  show("ready");

  $("sign").onclick = async () => {
    const b = $<HTMLButtonElement>("sign");
    b.disabled = true;
    b.textContent = "Signing…";
    $("error").textContent = "";
    try {
      const page: Page = { title: s.title, url: s.url, text: text(), selection: sel.checked };
      const proof = await signPage(await browserKey(store), page);
      await saveProof(store, proof);
      $("when").textContent = when(signedAt(proof));
      $("download").onclick = () => download(proof);
      show("done");
      $("download").focus();
    } catch (e) {
      $("error").textContent = /quota/i.test(String(e)) ? "No room left. Download and delete some saved pages first." : (e as Error).message;
      b.disabled = false;
      b.textContent = "Sign and save";
    }
  };
}

for (const b of document.querySelectorAll<HTMLElement>("[data-records]")) b.onclick = () => { void chrome.tabs.create({ url: chrome.runtime.getURL("records.html") }).then(() => window.close()); };
void start();
