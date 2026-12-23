import { endpoint } from './server.mjs';

const [host, port = '8788'] = process.argv.slice(2);
if (!host || new URL('https://' + host).host !== host) throw Error('Provide the exact public host name');
endpoint(host, (event) => console.log(event)).listen(Number(port), '127.0.0.1');
