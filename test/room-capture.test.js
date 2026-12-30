import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { parseRoomBody, roomRequest, watchRoomResponses } from "../src/room-capture.js";

test("room response matching accepts regional hosts without exposing signed parameters",()=>{
  assert.deepEqual(roomRequest("https://webcast.tiktok.com/webcast/room/enter/?room_id=123&other=secret"),
    {label:"Room entry",roomId:"123"});
  assert.equal(roomRequest("https://webcast.us.tiktok.com/webcast/room/info?roomId=4").roomId,"4");
  assert.equal(roomRequest("https://unrelated-tiktok.com/webcast/room/enter/"),null);
  assert.equal(roomRequest("https://webcast.us.tiktok.com/webcast/gift/list/"),null);
  assert.equal(roomRequest("https://www.tiktok.com/login"),null);
});

test("64-bit JSON identifiers survive as exact digits without altering display strings",()=>{
  const data=parseRoomBody('{"id":7724524564876692225,"userId":7234343434343434343,"users":[7878787878787878787],"nickname":"id: 7878787878787878787","status":2}');
  assert.deepEqual(data,{id:"7724524564876692225",userId:"7234343434343434343",users:["7878787878787878787"],nickname:"id: 7878787878787878787",status:2});
});

test("new browser receiver can navigate before Network.enable resolves and consumes the actual response once",async()=>{
  const network = new EventEmitter(), messages=[], requests=[];
  let resolveEnable;
  network.attach=()=>{};
  network.detach=()=>{};
  network.isAttached=()=>true;
  network.sendCommand=(method,params)=>{
    requests.push([method,params]);
    if(method==="Network.enable") return new Promise(resolve=>{resolveEnable=resolve;});
    return Promise.resolve({base64Encoded:true,body:Buffer.from('{"status_code":0}').toString("base64")});
  };
  const stop=watchRoomResponses({debugger:network,isDestroyed:()=>false},(p,r)=>messages.push([p,r]),assert.fail);
  assert.equal(typeof stop,"function");
  resolveEnable();
  const send=(method,requestId,url)=>network.emit("message",null,"Network."+method,{requestId,response:{url,status:200}});
  send("responseReceived","other","https://www.tiktok.com/login");
  send("loadingFinished","other");
  send("responseReceived","1","https://webcast.tiktok.com/webcast/room/enter/?room_id=7");
  send("loadingFinished","1");
  send("loadingFinished","1");
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(requests,[["Network.enable",undefined],["Network.getResponseBody",{requestId:"1"}]]);
  assert.deepEqual(messages,[[{status_code:0},{label:"Room entry",roomId:"7"}]]);
  stop();
  assert.equal(network.listenerCount("message"),0);
});
