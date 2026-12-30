import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ShowStore } from "../src/store.js";
import { normalizeGift } from "../src/gifts.js";
import { audience, captureGift, command, configuration, createStudio, displayData, expire, modes, standings } from "../src/studio.js";
import { tools } from "../src/widgets.js";
import { markup } from "../src/boards.js";

const cast = ["Rose","Coffee","Star","Crown"].map((gift,i) =>
  ({name:"Dancer "+(i+1),handle:"guest"+i,gift}));
function setup(patch={}) {
  const show = {title:"Practice",participants:[],gifts:[],studio:createStudio()};
  command(show,"save",{index:0,config:{...show.studio.slots[0].config, cast,seconds:10,...patch}});
  return show;
}
const raw = (msgId, gift="Rose", count=2) => ({
  common:{msgId}, user:{userId:"123",nickname:"Supporter"}, gift:{name:gift,diamondCount:5}, repeatCount:count
});
function add(show,at,gift="Rose",count=2) {
  const event=normalizeGift(raw(String(at),gift,count),show.participants,new Date(at));
  captureGift(show,event,null,at);
  show.gifts.unshift(event);
  return event;
}
function widget(show,id,op,patch={},at=0) {
  command(show,"widget",{id,op,config:{...show.studio.widgets[id].config,...patch}},at);
}
test("session, collection and round have distinct scoring windows", () => {
  const show=setup();
  add(show,90);
  command(show,"collect",{},100);
  add(show,200);
  command(show,"start",{},300);
  add(show,310);
  add(show,320,"Crown");
  command(show,"pause",{},400);
  add(show,500);
  assert.throws(()=>command(show,"activate",{index:1}),/End/);
  assert.throws(()=>command(show,"collect"),/End/);
  command(show,"resume",{},2400);
  add(show,12299,"Star",4);
  add(show,12300);
  assert.equal(expire(show,12299),false);
  assert.equal(expire(show,12300),true);
  assert.equal(expire(show,12301),false);
  assert.equal(standings(show,0).total,30);
  assert.equal(standings(show,0,true).total,70);
  assert.equal(show.studio.history[0].winner,"Dancer 3");
  assert.equal(show.studio.history[0].fans[0].points,30);
  command(show,"rotate");
  assert.equal(standings(show,0).rows[0].name,"Dancer 4");
  command(show,"collect");
  command(show,"clear");
  assert.equal(standings(show,0,true).total,0);
  assert.equal(show.gifts.length,7);
  assert.equal(show.studio.history.length,1);
});
test("isolated PK slots, combined local rankings, team sides and ties",()=>{
  const show=setup({mode:"creator"});
  command(show,"save",{index:1,config:{...show.studio.slots[1].config,cast}});
  command(show,"start",{},10);
  add(show,11);add(show,12,"Coffee");
  command(show,"end",{},20);
  assert.equal(show.studio.history[0].winner,"Red · Blue");
  command(show,"activate",{index:1});
  add(show,21,"Coffee",3);
  assert.equal(standings(show,0,true).total,20);
  assert.equal(standings(show,1,true).total,15);
  const html=markup("teams",displayData(show));
  assert.match(html,/CENTER/);
  assert.match(html,/15/);
});
test("all modes accept real cast members, escape display text and render valid sources",()=>{
  for (const mode of Object.keys(modes)) {
    const show=setup({name:"<script>",mode,cast:cast.map(m=>({...m,name:m.name+"<b>"}))});
    command(show,"start",{},0);
    add(show,10);
    const data=displayData(show);
    for (const view of ["active","slot0","badge0",...Object.keys(tools)]) {
      const html=markup(view,data);
      assert.doesNotMatch(html,/<script>|Dancer 1<b>|undefined|NaN/);
    }
    assert.match(markup("active",data),/&lt;script&gt;/);
    if (mode==="stage") assert.match(markup("active",data),/LV 3/);
    assert.doesNotMatch(JSON.stringify(data),/guest0|tiktokUserId|userId|participantId/);
  }
});
test("chat votes are unique per round and obey lineup, pause and deadline",()=>{
  const show=setup({unit:"chat"});
  const vote=(comment,at,id="123")=>audience(show,"chat",{comment,user:{userId:id}},at);
  command(show,"start",{},1);
  vote("4",2);vote("2",3);vote("1",4);
  vote("dancer 2",5,"124");
  command(show,"pause",{},6);
  vote("3",7,"125");
  command(show,"resume",{},8);
  vote("1",10003,"126");
  add(show,10);
  assert.equal(standings(show,0).ranking[0].name,"Dancer 2");
  assert.equal(standings(show,0).total,2);
  command(show,"reset");command(show,"start",{},10010);
  vote("1",10011);
  assert.equal(standings(show,0).total,1);
  assert.equal(standings(show,0,true).total,3);
});
test("configuration validation and restore are atomic",()=>{
  const show=setup(), c=show.studio.slots[0].config;
  for (const patch of [{mode:"unknown"},{size:9},{seconds:-1},{cast:[cast[0],cast[0]]},{goals:"7,3"},{cast:Array(13).fill({})}]) {
    assert.throws(()=>configuration({...c,...patch}));
  }
  const slots=show.studio.slots.map(s=>s.config);
  assert.throws(()=>command(show,"restore",{slots:[...slots.slice(0,7),{}]}));
  assert.equal(show.studio.slots[0].config,c);
  command(show,"restore",{slots});
  assert.deepEqual(show.studio.slots[0].config,c);
});
test("final gifts survive replay, manual reassignment, restart and room rollover",async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),"studio-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const store=new ShowStore(directory);
  await store.initialize();
  await store.beginStreamSession({roomId:"room1",hostUsername:"host"});
  const show=store.show;
  command(show,"save",{index:0,config:{...show.studio.slots[0].config,cast}});
  command(show,"start");
  const send=async data=>store.recordGift(normalizeGift(data,show.participants),data);
  const streak={...raw("1"),gift:{type:1,name:"Rose",diamondCount:5}};
  await send(streak);
  assert.equal(standings(show,0).total,0);
  assert.equal(show.studio.widgets.menu.values.grose,undefined);
  const final={...streak,repeatEnd:true,repeatCount:3};
  await send(final);await send(final);await send(streak);
  assert.equal(show.gifts.length,1);
  assert.equal(show.studio.widgets.menu.values.grose,3);
  assert.equal(standings(show,0).total,15);
  await store.assignGift(show.gifts[0].id,show.participants.find(p=>p.handle==="guest1").id);
  assert.equal(standings(show,0).ranking[0].name,"Dancer 2");
  command(show,"end");command(show,"collect");
  await send(final);
  const second=new ShowStore(directory);
  await second.initialize();
  assert.equal(second.show.studio.history[0].winner,"Dancer 2");
  assert.equal(second.show.studio.widgets.menu.values.grose,3);
  await second.beginStreamSession({roomId:"room2",hostUsername:"host"});
  assert.equal(second.show.studio.slots[0].config.cast.length,4);
  assert.equal(second.show.studio.history.length,1);
  assert.deepEqual(second.show.studio.widgets.menu.values,{});
  assert.equal(standings(second.show,0,true).total,0);
});
test("screenshot scene has four independently addressable awards and thirteen gift actions",()=>{
  const show=setup();
  widget(show,"banner","save",{name:"Studio <Crew>"});
  const items=structuredClone(show.studio.widgets.badges.config.items);
  items[0].source="Round leader";
  widget(show,"badges","save",{items});
  command(show,"start",{},1);
  add(show,2,"Rose",20);
  const data=displayData(show);
  const scene=markup("scene",data);
  assert.equal(scene.match(/data-cell=/g).length,13);
  assert.equal(scene.match(/data-position=/g).length,4);
  assert.equal(scene.match(/bc-hot/g).length,1);
  assert.match(scene,/Studio &lt;Crew&gt;/);
  assert.match(scene,/RT /);
  assert.match(scene,/<b>20<\/b>/);
  assert.match(markup("badge0",data),/Dancer 1/);
  command(show,"widget",{id:"menu",op:"adjust",index:5,delta:-1});
  assert.equal(show.studio.widgets.menu.values.grose,19);
  widget(show,"menu","pause");
  add(show,3);
  assert.equal(show.studio.widgets.menu.values.grose,19);
  widget(show,"menu","reset");
  assert.doesNotMatch(markup("scene",displayData(show)),/bc-hot/);
});
test("independent interaction tools handle comments, joins, follows, likes, gifts and draws",()=>{
  const show=setup(), w=show.studio.widgets;
  widget(show,"vote","save",{method:"Both",duration:2});
  widget(show,"vote","start");
  const user={userId:"123",nickname:"Jess"};
  for (const type of ["member","like","follow","chat"]) for (let i=0;i<2;i++) {
    audience(show,type,{user,comment:"2",likeCount:5},50);
  }
  add(show,100);
  add(show,2001);
  assert.deepEqual(w.vote.values,{0:2,1:1});
  assert.equal(w.goals.likes,10);
  assert.equal(w.goals.follows,1);
  assert.equal(w.goals.gifters,1);
  assert.equal(w.counter.values.grose,4);
  assert.equal(w.fireworks.recent.length,2);
  assert.equal(w.fountain.recent.length,4);
  assert.equal(w.label.recent[0].gift,"Rose");
  widget(show,"fans","quick");
  assert.equal(w.fans.winner,"Jess");
  const data=displayData(show);
  assert.equal(data.widgets.check.entries,1);
  assert.equal(data.widgets.likers.ranking[0].points,10);
  assert.equal(data.widgets.fans.entries,1);
  assert.equal(data.widgets.vote.people,undefined);
  widget(show,"wheel","spin");
  assert.ok(w.wheel.config.choices.includes(w.wheel.winner));
});
test("standalone timer resumes from remaining time and uses custom end text",()=>{
  const show=setup();
  widget(show,"timer","save",{duration:30,done:"Encore"});
  widget(show,"timer","start",{},100);
  widget(show,"timer","pause",{},10100);
  assert.equal(show.studio.widgets.timer.remaining,20000);
  widget(show,"timer","start",{},50000);
  assert.equal(show.studio.widgets.timer.deadline,70000);
  assert.match(markup("timer",displayData(show)),/Encore/);
});

test("solo rounds honor the current lead and mapped-only restriction",()=>{
  const show=setup({mode:"stage",unit:"count"});
  command(show,"promote",{id:show.studio.slots[0].config.cast[2].id});
  command(show,"start",{},0);
  add(show,1,"Mystery",4);
  add(show,2,"Coffee",3);
  assert.equal(standings(show,0).rows[0].name,"Dancer 3");
  assert.equal(standings(show,0).total,4);
  assert.equal(standings(show,0,true).total,7);
  const restricted=setup({mode:"freedom",onlyMapped:true});
  command(restricted,"start",{},0);
  add(restricted,1,"Mystery",10);
  add(restricted,2,"Rose");
  assert.equal(standings(restricted,0).total,10);
});

test("switching fan filters drops old entries and drawing does not repeat viewers",()=>{
  const show=setup();
  widget(show,"fans","save",{winners:3});
  for (let i=1;i<=3;i++) audience(show,"chat",{user:{userId:i,nickname:"Fan "+i},comment:"here"});
  widget(show,"fans","quick");
  const w=show.studio.widgets.fans;
  assert.deepEqual(w.winner.split(" · ").sort(),["Fan 1","Fan 2","Fan 3"]);
  assert.equal(w.recent.length,1);
  widget(show,"fans","save",{source:"Like"});
  assert.throws(()=>widget(show,"fans","quick"),/No eligible/);
});
