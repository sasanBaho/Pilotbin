// Preloaded into scripts under test (node --import): any network use ends the process with exit
// code 99 and a marker on stderr, so a test can prove a refusal happened before any request.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const trap = () => {
  process.stderr.write('NETWORK-USED\n');
  process.exit(99);
};
globalThis.fetch = trap;
http.request = trap;
https.request = trap;
net.connect = trap;
net.createConnection = trap;
