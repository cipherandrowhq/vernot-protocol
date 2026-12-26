// SPDX-License-Identifier: Apache-2.0
import { browserKey, checkProof, listProofs, pageOf, shortKey, signedAt, type Proof } from "./core";
import { endSaved, forget, linkFor, linkSaved, timeSaved } from "./saved";
import { linkUrl, outsideTime } from "./share";
import { $, copy, download, host, store, timeLine, when } from "./ui";

const el = (tag: string, cls: string, text: string) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const button = (text: string, label: string, onclick: () => void) => {
  const b = Object.assign(el("button", "quiet", text) as HTMLButtonElement, { onclick });
  b.setAttribute("aria-label", label);
  return b;
};

/** Pages being deleted, and what went wrong with a page, kept here because list() draws every row again. */
const deleting = new Set<string>(), wrong = new Map<string, string>();
/** The saved page whose sharing panel is open. */
let open = "";

/** The two extras for one saved page. Each says what it sends before the click that sends it. */
async function sharing(id: string, p: Proof): Promise<HTMLElement> {
  const panel = el("div", "panel", ""), bad = el("p", "bad-text", ""), link = await linkFor(store, id);
  bad.setAttribute("role", "alert");
  const row = (title: string, text: string, label: string, act: (b: HTMLButtonElement) => Promise<void>) => {
    const line = el("div", "", ""), words = el("p", "soft", ""), b = el("button", "second", label) as HTMLButtonElement;
    words.append(el("b", "", title), text);
    b.onclick = async () => {
      b.disabled = true;
      bad.textContent = "";
      try { await act(b); } catch (e) { if (panel.isConnected) bad.textContent = (e as Error).message; else { wrong.set(id, (e as Error).message); await list(); } }
      b.disabled = false;
    };
    line.append(words, b);
    return line;
  };
  if (!p.time) panel.append(row("Trusted time", "Sends VERNOT a fingerprint of this copy, never the text. Outside time services date it." + (link ? " The link you made keeps the copy without it: end it and make a new one." : ""), "Add the time", async (b) => {
    b.textContent = "Adding…";
    try { await timeSaved(store, id); } finally { b.textContent = "Add the time"; }
    await list();
  }));
  if (link) {
    const line = el("div", "", ""), url = Object.assign(document.createElement("input"), { className: "url", readOnly: true, value: linkUrl(link) }), b = el("button", "second", "Copy the link");
    url.setAttribute("aria-label", "Link to this copy");
    url.onfocus = () => url.select();
    b.onclick = () => void copy(b, url.value);
    line.append(url, b);
    panel.append(line, row(`Works until ${when(link.expires_at)}`, "After you end it, it can take a minute to stop everywhere.", "End the link", async () => { await endSaved(store, id); await list(); }));
  } else panel.append(row("Link to check it", "Stores a locked copy with VERNOT for 30 days. We can't read it. Anyone with the link can.", "Make a link", async (b) => {
    b.textContent = "Making…";
    try { await linkSaved(store, id); } finally { b.textContent = "Make a link"; }
    await list();
  }));
  panel.append(bad);
  return panel;
}

async function list(): Promise<void> {
  const all = await listProofs(store);
  $("empty").hidden = all.length > 0;
  $("list").replaceChildren(...await Promise.all(all.map(async ([id, p]) => {
    const page = pageOf(p), li = document.createElement("li"), name = page.title || host(page.url);
    const info = el("div", "info", "");
    info.append(el("b", "", name), el("span", "soft", `${host(page.url)} · ${when(signedAt(p))} · ${page.selection ? "selected text" : "whole page"}`));
    const time = await outsideTime(p).catch(() => null);
    info.append(el("span", "said", page.text.trim().slice(0, 140)));
    if (time) info.append(el("span", "ok", timeLine(time)));
    const link = await linkFor(store, id);
    if (link) info.append(el("span", "soft", `Anyone with the link can read it until ${when(link.expires_at)}`));
    // The first click asks, the second deletes: no dialog, and no slip of the mouse.
    const del = button("Delete", `Delete ${name}`, () => {
      if (del.dataset.sure) {
        del.disabled = true;
        del.textContent = "Deleting…";
        deleting.add(id);
        wrong.delete(id);
        void forget(store, id).then(() => { li.classList.add("gone"); }, (e: Error) => { wrong.set(id, e.message); }).then(() => {
          deleting.delete(id);
          wrong.has(id) || matchMedia("(prefers-reduced-motion: reduce)").matches ? void list() : setTimeout(() => void list(), 180);
        });
        return;
      }
      del.dataset.sure = "1";
      del.textContent = "Delete for good?";
      setTimeout(() => { if (del.disabled) return; delete del.dataset.sure; del.textContent = "Delete"; }, 4000);
    });
    if (deleting.has(id)) { del.disabled = true; del.textContent = "Deleting…"; }
    const oops = wrong.get(id);
    if (oops) info.append(Object.assign(el("span", "bad-text", oops), { role: "alert" }));
    const share = button("Share", `Share ${name}`, () => { open = open === id ? "" : id; wrong.delete(id); void list().then(() => document.querySelector<HTMLElement>(`[data-share="${CSS.escape(id)}"]`)?.focus()); });
    share.dataset.share = id;
    share.setAttribute("aria-expanded", String(open === id));
    li.append(info, share, button("Download", `Download ${name}`, () => download(p)), del, ...(open === id ? [await sharing(id, p)] : []));
    return li;
  })));
}

async function check(file: File | undefined): Promise<void> {
  if (!file) return;
  const r = await checkProof(await file.text()), out = $("result");
  out.className = r.ok ? "good" : "bad";
  if (r.ok) {
    const mine = r.keyId === (await browserKey(store)).keyId;
    out.replaceChildren(
      el("b", "", "✓ Unchanged since it was signed"),
      el("span", "", `${r.page.title || r.page.url} · signed ${when(r.signedAt)} by the signer's clock`),
      ...(r.time ? [el("span", "", `${timeLine(r.time)}.`)] : r.time === null ? [el("span", "bad-text", "It carries an outside time that could not be confirmed, so go by the signer's clock only.")] : []),
      el("span", "", mine ? "Signed by this browser." : "Signed in another browser. Call the sender and ask for the code on their Saved pages screen. It should be:"),
      ...(mine ? [] : [el("code", "", shortKey(r.keyId))]),
      el("pre", "", r.page.text),
    );
  } else out.replaceChildren(el("b", "", "✕ Does not check out"), el("span", "", r.reason), el("span", "", "Don't rely on it. Ask the sender for the original file."));
  out.hidden = false;
}

const drop = $("drop"), file = $<HTMLInputElement>("file");
file.onchange = () => { void check(file.files?.[0]); file.value = ""; };
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); void check(e.dataTransfer?.files[0]); };
void browserKey(store).then((id) => { $("key").textContent = id.keyId; $("code").textContent = shortKey(id.keyId); });
void list();
