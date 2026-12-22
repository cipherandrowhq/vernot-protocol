# Live-protocol checks (not run by `npm test`)

`run.mjs` drives the packed kit through real client libraries against local servers: a real SMTP server
(`smtp-server`) read through `nodemailer`, and the real `@slack/web-api` client pointed at a local HTTP server that
answers like `chat.postMessage`. It proves the signed bytes are the bytes on the wire. It is not a Gmail account, a
real mail provider or a Slack workspace.

    cd kit/vernot-email && npm pack && mkdir /tmp/live && cd /tmp/live && npm init -y >/dev/null \
      && npm i /path/to/vernot-email-*.tgz @vernotprotocol/sdk nodemailer smtp-server @slack/web-api \
      && cp /path/to/kit/vernot-email/test/live/run.mjs . && node run.mjs
