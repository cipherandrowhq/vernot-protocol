// Blog index: a topic link opens the whole topic. Old ?topic= links from the former filter still land on their topic.
(() => {
  const OLD = { "Releases": "releases", "Robots and drones": "robots", "Agent controls": "controls", "Payments": "payments", "Industries": "industries",
    "Compliance": "compliance", "Quantum safe": "quantum", "Integrations": "frameworks", "VERNOT Cloud and receipts": "cloud" };
  const open = id => {
    const topic = id && document.getElementById(id);
    if (!topic || !topic.matches(".blog-topic")) return null;
    const rest = topic.querySelector("details");
    if (rest) rest.open = true;
    return topic;
  };
  const old = OLD[new URLSearchParams(location.search).get("topic")];
  if (old) { history.replaceState(null, "", `${location.pathname}#${old}`); open(old)?.scrollIntoView(); }
  else open(location.hash.slice(1));
  addEventListener("hashchange", () => open(location.hash.slice(1)));
})();
