import { createApp } from './app.js';
const {app,attachWebSocket,close,setupToken}=createApp();
const port=Number(process.env.PORT||5181);
const server=app.listen(port,'127.0.0.1',()=>{
  console.log(`Donefac API listening on http://127.0.0.1:${port}`);
  const token=setupToken();
  // The development web server (WEB_PORT) proxies /api to this process.
  if(token)console.log(`Donefac first administrator setup: http://127.0.0.1:${process.env.WEB_PORT||5173}/#/setup/${token}`);
});
attachWebSocket(server);
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{server.close(()=>process.exit(0));close();});
