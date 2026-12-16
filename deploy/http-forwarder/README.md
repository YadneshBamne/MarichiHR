# Plain-http forwarder for terminals

Some terminals (Hikvision, ZKTeco, eSSL, Timmy) cannot use https, and Railway only answers https. This one-file service takes the
terminal's plain-http post and passes it on, unchanged, to the MarichiHR API over https. It stores nothing, logs no bodies, and only
passes on `/hik/<serial>/<token>` and `/iclock/*`. Everything else answers 404. `GET /health` answers ok.

Run it on any small always-on machine with a public address and Node 18+ (a cheap VPS, or a free-tier VM). No packages to install.

    UPSTREAM=https://marichihrapi-production.up.railway.app PORT=80 node forwarder.js

Check it: `node forwarder.js --selfcheck`.

Then point each terminal at the forwarder's address and port 80 (not Railway), and keep the path from the Terminals page.
Open only port 80 in that machine's firewall. If the terminal can use https, skip all of this and use the Railway address.

Add `DEVICE_PUSH_HOST` and `DEVICE_PUSH_PORT` to the API settings so the Terminals page shows the plain address to HR.
Keep it running with a process manager (for example `pm2 start forwarder.js`).
