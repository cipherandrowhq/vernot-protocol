// Cloudflare Pages Function for "/" only (functions/index.js matches the root path, nothing else).
// The dashboard host (dash.vernot.dev) is the same Pages project as vernot.dev, so its root used to
// show the protocol home with no way in. On a dash.* host, "/" goes to the dashboard's sign-in page
// at /account/ (query string kept, e.g. for links that carry one). Every other host and path is untouched.

export const dashTarget = url => {
  const u = new URL(url);
  if (!u.hostname.startsWith("dash.") || u.pathname !== "/") return null;
  return `${u.origin}/account/${u.search}`;
};

export const onRequest = ctx => {
  const to = dashTarget(ctx.request.url);
  return to ? Response.redirect(to, 302) : ctx.next();
};
