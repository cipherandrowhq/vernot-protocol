// A new team's first page is one card with three steps. This waits for it and says where they landed.
async function getStarted(p) {
  await p.waitForSelector("#firstRun");
  return p.locator(".main h1").innerText();
}
/** From the card to one of the other ways to connect, the way a person does: "self", "n8n" or "other". */
getStarted.other = async (p, way = "self") => { await p.click(`[data-first="${way}"]`); await p.waitForSelector(".starthere .waypick"); };
module.exports = getStarted;
