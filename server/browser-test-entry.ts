// Browser test server only (scripts/browser-test-server.mjs). Pages are signed in
// automatically as the first member and can switch members through
// POST /api/auth/test-session; real sign-in stays required everywhere else.
import { createApp } from './app.js';
const {app,attachWebSocket,close}=createApp({ testLogin: true });
const port=Number(process.env.PORT||5181);
const server=app.listen(port,'127.0.0.1',()=>console.log(`Donefac browser test API listening on http://127.0.0.1:${port}`));
attachWebSocket(server);
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{server.close(()=>process.exit(0));close();});
