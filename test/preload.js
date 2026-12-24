// Csak teszthez: rögzített, léptethető óra, és a szerver mindig csak a 127.0.0.1-en nyílik meg.
const net = require('net');
const RealDate = Date;
let now = RealDate.parse(process.env.FAKE_NOW);
globalThis.Date = class extends RealDate {
  constructor(...args) { args.length ? super(...args) : super(now); }
  static now() { return now; }
};
process.on('message', ms => { now += ms; process.send({ now }); });
process.on('disconnect', () => process.exit());

const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, host, cb) {
  if (typeof host === 'function') { cb = host; host = undefined; }
  return listen.call(this, port, '127.0.0.1', () => {
    if (cb) cb();
    process.send({ requestedHost: host || null });
  });
};
