// SPDX-License-Identifier: Apache-2.0
import { browserKey, saveProof, signPage, signedAt, type Page, type Proof } from "./core";
import { linkSaved, timeSaved } from "./saved";
import { linkUrl, outsideTime } from "./share";
import { $, copy, download, host, show, store, timeLine, when } from "./ui";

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
  const timed = $<HTMLInputElement>("timed");
  timed.onchange = () => { $("stays").textContent = timed.checked ? "The text stays on this computer" : "Stays on this computer"; };
  preview();
  show("ready");

  $("sign").onclick = async () => {
    const b = $<HTMLButtonElement>("sign");
    b.disabled = true;
    b.textContent = "Signing…";
    $("error").textContent = "";
    try {
      const page: Page = { title: s.title, url: s.url, text: text(), selection: sel.checked };
      let proof = await signPage(await browserKey(store), page);
      // Saved before anything is sent, so a lost connection never loses the copy.
      const id = await saveProof(store, proof);
      let note = "";
      if (timed.checked) {
        b.textContent = "Adding the time…";
        try {
          proof = await timeSaved(store, id);
          note = `${timeLine((await outsideTime(proof))!)}.`;
        } catch (e) {
          $("no-time").textContent = `No trusted time was added. ${(e as Error).message} You can add it later: Saved pages, then Share.`;
        }
      }
      done(id, proof, note || `${when(signedAt(proof))}, by this computer's clock`);
    } catch (e) {
      $("error").textContent = /quota/i.test(String(e)) ? "No room left. Download and delete some saved pages first." : (e as Error).message;
      b.disabled = false;
      b.textContent = "Sign and save";
    }
  };
}

function done(id: string, proof: Proof, note: string): void {
  $("when").textContent = note;
  $("download").onclick = () => download(proof);
  $("link").onclick = async () => {
    const b = $<HTMLButtonElement>("link");
    b.disabled = true;
    b.textContent = "Making the link…";
    $("link-error").textContent = "";
    try {
      const l = await linkSaved(store, id);
      const url = $<HTMLInputElement>("url");
      url.value = linkUrl(l);
      url.onfocus = () => url.select();
      $("ends").textContent = `Works until ${when(l.expires_at)}. End it sooner under Saved pages.`;
      $("copy").onclick = () => copy($("copy"), url.value);
      $("share").hidden = true;
      $("linked").hidden = false;
      // Sending the link is now the likely next step.
      $("download").className = "second";
      $("copy").className = "main";
      $("done").append($("download"));
      $("copy").focus();
    } catch (e) {
      $("link-error").textContent = (e as Error).message;
      b.disabled = false;
      b.textContent = "Make a link";
    }
  };
  show("done");
  $("download").focus();
}

for (const b of document.querySelectorAll<HTMLElement>("[data-records]")) b.onclick = () => { void chrome.tabs.create({ url: chrome.runtime.getURL("records.html") }).then(() => window.close()); };
void start();
