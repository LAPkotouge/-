const $ = id => document.getElementById(id);
const KEY_CFG = "taikai_voice_cfg_v1";
const KEY_REC = "taikai_voice_rec_v1";
const KEY_QUEUE = "taikai_voice_queue_v1";
const KEY_MAN = "taikai_voice_man_mode_v1";
const KEY_SEQ = "taikai_voice_seq_v1";
const KEY_PACK = "lap_number_v31_pack_mode";
const KEY_FIELD_LOCK = "lap_number_v31_field_lock";

let cfg = { event:"大会名未設定", date:"", mode:"MARATHON", bibRange:"MIXED", point:"地点未設定", staff:"", top:"", relayGap:1, endpoint:"", sheetId:"", sheetName:"" };
let records = [], sendQueue = [], ok = 0, muri = 0, recognition = null, listening = false, restartTimer = null, deferredInstall = null, manMode = false, seqCounter = 0;
let lastSpeech = "—";
let speechCandidateTs = 0;
let packMode = false;
let lastRecognitionConfidence = 0;
let lastRecognitionDelayMs = 0;
let fieldLock = false;
let micTestPassed = false;
let raceLiveMode = false;
let packExpectedCount = 0;
let pendingGapCount = 0;
let pendingGapCaptureTs = 0;

let v31AudioContext=null;
function v31PlaySound(kind){
 if(cfg.keySound===false||listening)return;
 try{
 const AC=window.AudioContext||window.webkitAudioContext;if(!AC)return;
 const ac=v31AudioContext||(v31AudioContext=new AC());
 const play=()=>{if(cfg.keySound===false||listening||ac.state!=="running")return;
 const tones={digit:[1050],back:[550],register:[1050,1450],muri:[740],cancel:[350]}[kind]||[];
 tones.forEach((hz,i)=>{const duration=kind==="muri"?0.18:0.05;const start=ac.currentTime+i*0.075,o=ac.createOscillator(),g=ac.createGain();o.type="sine";o.frequency.value=hz;g.gain.setValueAtTime(0,start);g.gain.linearRampToValueAtTime(0.25,start+0.004);g.gain.exponentialRampToValueAtTime(0.001,start+duration-0.005);o.connect(g);g.connect(ac.destination);o.start(start);o.stop(start+duration);});};
 if(ac.state==="running")play();else ac.resume().then(play).catch(()=>{});
 }catch{}
}
function load(){
  try{ Object.assign(cfg, JSON.parse(localStorage.getItem(KEY_CFG)||"{}")); }catch{}
  cfg.relayGap = Math.max(1, Math.min(60, Number(cfg.relayGap)||1));
  cfg.bibRange = ["NORMAL","MAN","MIXED"].includes(cfg.bibRange) ? cfg.bibRange : "MIXED";
  cfg.sheetId = String(cfg.sheetId||"").trim();
  cfg.sheetName = String(cfg.sheetName||"").trim();
  try{ records = JSON.parse(localStorage.getItem(KEY_REC)||"[]"); }catch{ records=[]; }
  try{ sendQueue = JSON.parse(localStorage.getItem(KEY_QUEUE)||"[]"); }catch{ sendQueue=[]; }
  const pendingRemovals=new Set(sendQueue.filter(item=>item.action==="RECORD_REMOVE_V13").map(item=>String(item.id)));
  for(const record of records){
    if(pendingRemovals.has(String(record.id)))record.cancelled=true;
  }
  manMode = false; // V31: 万台は自動判定。旧端末設定は使用しない。
  packMode = localStorage.getItem(KEY_PACK)==="1";
  fieldLock = localStorage.getItem(KEY_FIELD_LOCK)==="1";
  seqCounter = Number(localStorage.getItem(KEY_SEQ)||0) || 0;
  migrateSequenceNumbers();
  recount(); render(); processQueue();
}

function migrateSequenceNumbers(){
  const oldest=[...records].sort((a,b)=>(Number(a.ts)||0)-(Number(b.ts)||0));
  let max=seqCounter;
  for(const r of oldest){
    if(Number(r.seqNo)>0){ max=Math.max(max,Number(r.seqNo)); continue; }
    max+=1; r.seqNo=max;
  }
  seqCounter=max;
  save();
}

function save(){
  localStorage.setItem(KEY_CFG, JSON.stringify(cfg));
  localStorage.setItem(KEY_REC, JSON.stringify(records));
  localStorage.setItem(KEY_QUEUE, JSON.stringify(sendQueue));
  localStorage.removeItem(KEY_MAN);
  localStorage.setItem(KEY_SEQ, String(seqCounter));
  localStorage.setItem(KEY_PACK, packMode ? "1" : "0");
  localStorage.setItem(KEY_FIELD_LOCK, fieldLock ? "1" : "0");
}

function nextSeq(){ seqCounter+=1; return seqCounter; }
function recount(){ ok=records.filter(r=>r.recognized&&!r.cancelled&&!r.invalidGap).length; muri=records.filter(r=>!r.recognized&&!r.cancelled).length; }
function esc(s){ return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c])); }
function now(){ return new Date().toLocaleTimeString("ja-JP",{hour12:false}); }
function modeName(){ return cfg.mode==="EKIDEN" ? "駅伝" : cfg.mode==="EKIDEN_LAP" ? "周回型駅伝" : cfg.mode==="RELAY" ? "リレーマラソン" : "マラソン"; }
function fmtDate(s){ if(!s)return ""; const p=s.split("-"); return p.length===3?`${Number(p[0])}年${Number(p[1])}月${Number(p[2])}日`:s; }
function destinationLabel(){ if(cfg.sheetName)return cfg.sheetName; if(cfg.sheetId)return `ID:${cfg.sheetId}`; return "標準スプレッドシート"; }
function topRemain(){ if(!cfg.top)return "未設定"; const p=cfg.top.split(":").map(Number); if(p.length<2)return "未設定"; const n=new Date(),t=new Date(); t.setHours(p[0],p[1],p[2]||0,0); let sec=Math.floor((t-n)/1000),sign=sec<0?"+":"-"; sec=Math.abs(sec); return sign+String(Math.floor(sec/3600)).padStart(2,"0")+":"+String(Math.floor(sec%3600/60)).padStart(2,"0")+":"+String(sec%60).padStart(2,"0"); }

function renderHistory(){
  const h=$("history"); if(!h)return;
  const active=records.filter(r=>!r.cancelled).slice(0,6);
  h.innerHTML=active.map(r=>{
    let tag="";
    if(["RELAY","EKIDEN_LAP"].includes(r.mode)&&r.invalidGap) tag='<span class="historyTag duplicateTag">時差重複</span>';
    else if(["RELAY","EKIDEN_LAP"].includes(r.mode)&&r.lap) tag=`<span class="historyTag relayTag">${esc(r.lap)}${r.mode==="EKIDEN_LAP"?"区通過":"周目"}</span>`;
    else if(r.suspiciousRepeat) tag='<span class="historyTag duplicateTag">重複候補</span>';
    else if(r.duplicate) tag='<span class="historyTag duplicateTag">再登場</span>';
    else if(r.invalidGap) tag='<span class="historyTag invalidTag">無効</span>';
    return `<div class="row"><span>${esc(r.seqNo||"")}</span><span class="numberCell"><span class="historyNumber">${esc(r.value)}</span>${tag}</span><span>${esc(r.time)}</span></div>`;
  }).join("");
}




function confirmCriticalAction(label,phrase){
  if(fieldLock){const s=$("status");if(s)s.textContent="🔒 誤操作防止ON：先にロックを解除してください";return false;}
  if(!confirm("【重大操作】"+label+"\n\nこの操作は通常の受付中には使用しません。\n続行しますか？"))return false;
  const entered=prompt("最終確認です。実行する場合は「"+phrase+"」と入力してください。","");
  if(entered!==phrase){const s=$("status");if(s)s.textContent="重大操作を中止しました";return false;}
  return true;
}

function renderFieldLock(){
  const btn=$("v31FieldLockBtn");if(!btn)return;
  btn.textContent=fieldLock?"🔒 誤操作防止 ON":"🔓 誤操作防止 OFF";btn.classList.toggle("on",fieldLock);
  // Keep reception, direct input, MURI and last-cancel usable. Lock setup/destructive controls.
  const protectedIds=["clearBtn","sheetClearBtn","restoreBtn","sharedSaveBtn","sharedDeleteBtn","createEventBtn"];
  protectedIds.forEach(id=>{const el=$(id);if(el)el.classList.toggle("v31LockedControl",fieldLock);});
}
function toggleFieldLock(){
  fieldLock=!fieldLock;save();renderFieldLock();
  const s=$("status");if(s)s.textContent=fieldLock?"🔒 誤操作防止ON：受付操作だけ使用できます":"🔓 誤操作防止を解除しました";
}


function renderStartFlow(){
  const wrap=$("v31StartSteps");if(!wrap)return;
  const eventOk=!!(cfg.event&&cfg.point&&cfg.staff);
  const speechOk=!!(window.SpeechRecognition||window.webkitSpeechRecognition);
  const networkOk=navigator.onLine;
  const steps=[
    ["大会・地点",eventOk],["音声対応",speechOk],["通信",networkOk],["音声テスト",micTestPassed]
  ];
  wrap.innerHTML=steps.map(([n,ok])=>`<span class="${ok?"ok":"ng"}">${ok?"✓":"△"} ${n}</span>`).join("");
}


let flashTimer=0;

function flashPackAccepted(values,confidence=0){
  if(true)return; // Normal acceptance flash disabled; rely on latest-reception display.
  const box=$("v31Flash"),no=$("v31FlashNo"),meta=$("v31FlashMeta");if(!box||!no||!meta)return;
  clearTimeout(flashTimer);
  const low=Number(confidence)>0&&Number(confidence)<0.45;
  box.className="v31Flash show"+(low?" warn":"");
  no.style.fontSize=values.length>=5?"min(16vw,82px)":values.length>=3?"min(20vw,105px)":"min(26vw,135px)";
  no.textContent=values.join(" → ");
  meta.textContent=low?`⚠ 集団 ${values.length}人・認識注意 ${Math.round(Number(confidence)*100)}%`:`✓ 集団受付 ${values.length}人`;
  flashTimer=setTimeout(()=>{box.className="v31Flash";no.style.fontSize="";},1100);
}

function flashAccepted(value,confidence=0,isMuri=false){
  if(true)return; // Normal acceptance flash disabled.
  const box=$("v31Flash"),no=$("v31FlashNo"),meta=$("v31FlashMeta");if(!box||!no||!meta)return;
  clearTimeout(flashTimer);
  const low=Number(confidence)>0&&Number(confidence)<0.45;
  box.className="v31Flash show"+(isMuri?" muri":low?" warn":"");
  no.textContent=isMuri?"ムリ":value;
  meta.textContent=isMuri?"1人カウント":low?`⚠ 認識注意　確信度 ${Math.round(Number(confidence)*100)}%`:"✓ 受付";
  flashTimer=setTimeout(()=>{box.className="v31Flash";},300);
}

function latestUndoableRecord(){
  return records.find(r=>!r.cancelled&&!r.invalidGap)||null;
}
function renderQuickUndo(){
  const b=$("v31QuickUndoBtn"),i=$("v31UndoInfo");if(!b||!i)return;
  const r=latestUndoableRecord();
  b.disabled=!r;
  i.textContent=r?`取消対象：No.${r.seqNo}　${r.value}　${r.time}`:"取消対象：なし";
}
function quickUndoLatest(){
  const r=latestUndoableRecord();if(!r){$("status").textContent="取消できる直前データがありません";return;}
  const age=Math.max(0,Math.round((Date.now()-(Number(r.captureTs)||Number(r.ts)||Date.now()))/1000));
  if(age>30&&!confirm(`直前記録「${r.value}」は${age}秒前です。取消しますか？`))return;
  cancelRecord(r.id);
  $("status").textContent=`↩ 直前1件を取消：${r.value}`;
  renderQuickUndo();
}

function setRaceLiveMode(on){
  raceLiveMode=!!on;document.body.classList.toggle("v31-race-live",raceLiveMode);
  const exitBtn=$("v31ExitRaceBtn");if(exitBtn)exitBtn.hidden=!raceLiveMode;
  renderStartFlow();renderQuickUndo();
}
function startRaceReception(){
  const eventOk=!!(cfg.event&&cfg.point&&cfg.staff);
  const speechOk=!!(window.SpeechRecognition||window.webkitSpeechRecognition);
  if(!eventOk){$("status").textContent="大会・地点・担当者を設定してください";return;}
  if(!fieldLock){fieldLock=true;save();renderFieldLock();}
  setRaceLiveMode(true);
  if(speechOk&&!listening)startRecognition();
  else if(!speechOk)$("status").textContent="本番モード開始：音声非対応のため手入力で受付できます";
}


function renderLiveCounters(){
  const active=records.filter(r=>!r.cancelled&&!r.invalidGap);
  const muri=active.filter(r=>!r.recognized||r.value==="ムリ").length;
  const bib=active.length-muri;
  const set=(id,v)=>{const e=$(id);if(e)e.textContent=String(v);};
  set("v31CountBib",bib);set("v31CountMuri",muri);set("v31CountTotal",active.length);set("v31CountQueue",sendQueue.length);
  const q=$("v31CountQueue");if(q&&q.parentElement)q.parentElement.classList.toggle("queueWarn",sendQueue.length>0);
}

function renderFieldAlert(){
  const box=$("v31FieldAlert"),main=$("v31FieldAlertMain"),sub=$("v31FieldAlertSub");if(!box||!main||!sub)return;
  const q=sendQueue.length;
  if(!navigator.onLine){box.className="v31FieldAlert offline";main.textContent="オフライン";sub.textContent=q?`端末保存中・未送信 ${q}件`:"端末保存で受付継続";return;}
  if(q>=10){box.className="v31FieldAlert danger";main.textContent="未送信増加";sub.textContent=`${q}件を端末保持・自動再送中`;return;}
  if(q>0){box.className="v31FieldAlert warn";main.textContent="送信待ち";sub.textContent=`未送信 ${q}件`;return;}
  if(lastRecognitionConfidence>0&&lastRecognitionConfidence<0.45){box.className="v31FieldAlert warn";main.textContent="音声認識 注意";sub.textContent=`確信度 ${Math.round(lastRecognitionConfidence*100)}%`;return;}
  box.className="v31FieldAlert ok";main.textContent=listening?"音声受付 正常":"受付準備OK";sub.textContent=lastRecognitionDelayMs?`直近認識 約${lastRecognitionDelayMs}ms`:"未送信 0件";
}

function render(){
  $("event").textContent=cfg.event; $("eventDate").textContent=fmtDate(cfg.date); $("point").textContent=cfg.point||"地点未設定"; $("staff").textContent="担当："+(cfg.staff||"未設定"); $("destination").textContent="保存先："+destinationLabel();
  if($("modeBadge")) $("modeBadge").textContent=modeName();
  $("connectionState").textContent=navigator.onLine?"● 接続中":"● オフライン"; $("connectionState").className=navigator.onLine?"connected":"offline";
  $("currentTime").textContent=now(); $("countdown").textContent=topRemain(); recount();
  $("okCount").textContent=ok; $("muriCount").textContent=muri; $("totalCount").textContent=ok+muri;
  const latest=records.find(r=>!r.cancelled); $("latest").textContent=latest?.value||"—"; if($("latestSub"))$("latestSub").textContent=""; if($("rawSpeechValue"))$("rawSpeechValue").textContent=lastSpeech||"—"; renderHistory();
  $("voiceBtn").textContent=listening?"🛑 音声受付停止":"🎤 ナンバー読み上げ開始"; $("voiceBtn").classList.toggle("on",listening);
  $("status").textContent=(listening?"●音声受付中":"停止中")+(sendQueue.length?` ⚠未送信${sendQueue.length}件`:""); $("status").classList.toggle("voiceActiveStatus",listening);
  const pb=$("packModeBtn");if(pb){pb.innerHTML="<span>集団</span><span>モード</span>";pb.setAttribute("aria-label",packMode?"集団モード ON":"集団モード OFF");pb.title=packMode?"集団モード ON":"集団モード OFF";pb.classList.toggle("on",packMode);}
  const ph=$("packModeHint");if(ph)ph.textContent=packMode?"連続番号をまとめて読み上げ可":"通常受付";
  const b=$("manModeBtn"); if(b)b.hidden=true;
  const mh=$("manModeHint");if(mh)mh.hidden=true; const rw=$("relayGapWrap");if(rw)rw.hidden=!["RELAY","EKIDEN_LAP"].includes(cfg.mode); renderFieldAlert(); renderFieldLock(); renderStartFlow(); renderPackCountControls(); renderLiveCounters();
}
function refreshClock(){ if($("currentTime"))$("currentTime").textContent=now(); if($("countdown"))$("countdown").textContent=topRemain(); }

function normalizeSpeech(s){ return (s||"").normalize("NFKC").replace(/[\s・,、。]/g,"").replace(/[ー－―—]/g,"-").replace(/の区/g,"区"); }
const digitKana={ゼロ:"0",レイ:"0",イチ:"1",イッ:"1",ニ:"2",ニー:"2",サン:"3",ヨン:"4",シ:"4",ゴ:"5",ロク:"6",ナナ:"7",シチ:"7",ハチ:"8",キュウ:"9",キュー:"9",ク:"9"};
const jpRead={ゼロ:"零",レイ:"零",イチ:"一",イッ:"一",ニ:"二",ニー:"二",サン:"三",ヨン:"四",シ:"四",ゴ:"五",ロク:"六",ナナ:"七",シチ:"七",ハチ:"八",キュウ:"九",キュー:"九",ク:"九",マン:"万",マンク:"万",セン:"千",ゼン:"千",ヒャク:"百",ビャク:"百",ピャク:"百",ジュウ:"十",ジュー:"十"};
const jpDigit={零:0,〇:0,一:1,二:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
function kanaDigitsToNumber(s){ let x=normalizeSpeech(s),out="",keys=Object.keys(digitKana).sort((a,b)=>b.length-a.length); while(x){let found=false;for(const k of keys)if(x.startsWith(k)){out+=digitKana[k];x=x.slice(k.length);found=true;break}if(!found)return null}if(!out||out.length>5)return null;const n=Number(out);return n>=1&&n<=99999?n:null; }
function jpToNumber(s){ let x=normalizeSpeech(s);Object.keys(jpRead).sort((a,b)=>b.length-a.length).forEach(k=>x=x.replaceAll(k,jpRead[k]));let total=0,section=0,num=0,has=false;for(const ch of x){if(jpDigit[ch]!==undefined){num=jpDigit[ch];has=true}else if(ch==="十"||ch==="百"||ch==="千"){section+=(num||1)*({十:10,百:100,千:1000}[ch]);num=0;has=true}else if(ch==="万"){section+=num;total+=section*10000;section=0;num=0;has=true}else return null}return has?total+section+num:null; }
function digitTextToNumber(s){ const d=s.replace(/[^0-9]/g,"");if(!d)return null;const n=Number(d);return d&&n>=1&&n<=99999?n:null; }
function bibInRange(n){
  n=Number(n); if(!Number.isFinite(n))return false;
  if(cfg.bibRange==="NORMAL")return n>=1&&n<=9999;
  if(cfg.bibRange==="MAN")return n>=10000&&n<=99999;
  return n>=1&&n<=99999;
}
function parseNumber(raw){ const s=normalizeSpeech(raw); if(/むり|無理/i.test(s))return "MURI"; if(/キャンセル|きゃんせる|取り消し|とりけし|取消|戻す|もどす/.test(s))return "CANCEL"; if(cfg.mode==="EKIDEN"){let m=s.match(/(\d{1,4})-(\d{1,2})/);if(!m)m=s.match(/(\d{1,4}).{0,3}?(\d{1,2})区/);if(!m)m=s.match(/(\d{1,4})の(\d{1,2})/);if(!m)return null;const a=Number(m[1]),b=Number(m[2]);return a>=1&&a<=9999&&b>=1&&b<=25?`${a}-${b}`:null;} const candidates=[];const d=digitTextToNumber(s);if(d!==null)candidates.push({n:d,score:1});const kd=kanaDigitsToNumber(s);if(kd!==null)candidates.push({n:kd,score:8});const j=jpToNumber(s);if(j!==null)candidates.push({n:j,score:/万|千|百|十/.test(s)?10:2});candidates.sort((a,b)=>b.score-a.score);for(const c of candidates)if(bibInRange(c.n))return String(c.n);return null; }
function relayLast(value){
  // V31: old records may have been created before mode was stored consistently.
  // For relay reception, find the latest valid same-number record in the current event/point.
  const target=String(value);
  return records.find(r=>{
    if(r.cancelled||r.invalidGap||!r.recognized||String(r.value)!==target)return false;
    if(r.event&&cfg.event&&r.event!==cfg.event)return false;
    if(r.point&&cfg.point&&r.point!==cfg.point)return false;
    return true;
  })||null;
}
function timeFromTs(ts){ return new Date(ts||Date.now()).toLocaleTimeString("ja-JP",{hour12:false}); }
function makeRecordBase(value,recognized,rawSpeech,captureTs,confidence=0,inputType=""){
  const recognizedTs=Date.now(), acceptedTs=Number(captureTs)||recognizedTs;
  return {id:recognizedTs+"_"+Math.random().toString(36).substr(2,5),seqNo:nextSeq(),value,recognized,time:timeFromTs(acceptedTs),ts:acceptedTs,captureTs:acceptedTs,recognizedTs,recognitionDelayMs:Math.max(0,recognizedTs-acceptedTs),confidence:Number(confidence)||0,inputType:inputType||(recognized?"音声認識":"ボタン"),event:cfg.event,date:cfg.date,point:cfg.point,staff:cfg.staff,mode:cfg.mode,rawSpeech,sheetId:cfg.sheetId||"",endpoint:cfg.endpoint||"",masterId:recordMasterId(),relayGap:cfg.relayGap};
}

function add(value,recognized=true,rawSpeech="",captureTs=0,confidence=0,inputType=""){
  if(rawSpeech)lastSpeech=rawSpeech;
  if(cfg.mode==="EKIDEN_LAP"&&recognized&&value!=="ムリ"){
    const prev=relayLast(value),currentTs=Number(captureTs)||Date.now();
    const prevTs=prev?(Number(prev.captureTs)||Number(prev.ts)||0):0;
    const diff=prev?Math.max(0,(currentTs-prevTs)/1000):0;
    if(prev&&diff<=cfg.relayGap*60){
      const rec={...makeRecordBase(value,true,rawSpeech,captureTs,confidence,inputType),invalidGap:true,invalidSeconds:Math.round(diff),duplicate:true,duplicateSeconds:Math.round(diff),suspiciousRepeat:true,lap:prev.lap,section:prev.lap};
      records.unshift(rec);if(cfg.endpoint)sendQueue.push(rec);save();render();(window.v31ReliableSend?window.v31ReliableSend():processQueue());
      $("status").textContent=`⚠ ${value}：重複（${Math.round(diff)}秒差／${prev.lap||1}区通過のまま）`;return;
    }
    const lap=prev?(Number(prev.lap)||1)+1:1;
    const rec={...makeRecordBase(value,true,rawSpeech,captureTs,confidence,inputType),duplicate:false,lap,section:lap};
    records.unshift(rec);if(cfg.endpoint)sendQueue.push(rec);save();render();(window.v31ReliableSend?window.v31ReliableSend():processQueue());
    $("status").textContent=`✓ ${value}：${lap}区通過`;return;
  }
  if(cfg.mode==="RELAY"&&recognized){const prev=relayLast(value);if(prev){const currentTs=Number(captureTs)||Date.now(),prevTs=Number(prev.captureTs)||Number(prev.ts)||0,diff=Math.max(0,(currentTs-prevTs)/1000);if(diff<=cfg.relayGap*60){const rec={...makeRecordBase(value,true,rawSpeech,captureTs,confidence,inputType),invalidGap:true,invalidSeconds:Math.round(diff),duplicate:true,duplicateSeconds:Math.round(diff),suspiciousRepeat:true,lap:prev.lap};records.unshift(rec);if(cfg.endpoint)sendQueue.push(rec);save();render();(window.v31ReliableSend?window.v31ReliableSend():processQueue());$("status").textContent=`⚠ ${value}：${Math.round(diff)}秒差・時差重複（${prev.lap||1}周目のまま）`;return;}}const lap=prev?(Number(prev.lap)||1)+1:1;const rec={...makeRecordBase(value,true,rawSpeech,captureTs,confidence,inputType),duplicate:false,lap};records.unshift(rec);if(cfg.endpoint)sendQueue.push(rec);save();render();(window.v31ReliableSend?window.v31ReliableSend():processQueue());return;}
  const previous=recognized?records.find(r=>!r.cancelled&&!r.invalidGap&&r.recognized&&r.value===value):null;
  const duplicate=!!previous;
  const duplicateSeconds=previous?Math.max(0,Math.round(((Number(captureTs)||Date.now())-(Number(previous.captureTs)||Number(previous.ts)||0))/1000)):0;
  const suspiciousRepeat=!!previous&&duplicateSeconds<=300;
  const rec={...makeRecordBase(value,recognized,rawSpeech,captureTs,confidence,inputType),duplicate,duplicateSeconds,suspiciousRepeat};
  flashAccepted(value,confidence,!recognized||value==="ムリ");records.unshift(rec);if(cfg.endpoint)sendQueue.push(rec);save();render();(window.v31ReliableSend?window.v31ReliableSend():processQueue());if(suspiciousRepeat)$("status").textContent=`⚠ ${value}：${duplicateSeconds}秒前にも受付（重複候補）`;
  else if(duplicate)$("status").textContent=`△ ${value}：過去にも受付あり（${duplicateSeconds}秒前）`;
}
function showRecognitionRaw(s){ lastSpeech=s||"（空）";if($("rawSpeechValue"))$("rawSpeechValue").textContent=lastSpeech; }
function recordMasterId(){
  return String($("sharedMasterId")?.value||localStorage.getItem("lap_number_active_master_id")||localStorage.getItem("lap_number_shared_master_id")||localStorage.getItem("taikai_voice_shared_master_id_v1")||"").trim();
}
function removeRecord(r, reason){
  const pending=sendQueue.find(item=>String(item.id)===String(r.id));
  const original=pending||r;
  const removal={
    ...original,
    endpoint:original.endpoint??cfg.endpoint,
    masterId:original.masterId??recordMasterId(),
    sheetId:original.sheetId??cfg.sheetId,
    relayGap:original.relayGap??cfg.relayGap,
    action:"RECORD_REMOVE_V13"
  };
  const other=sendQueue.filter(item=>String(item.id)!==String(r.id));
  if(removal.endpoint&&r.id) other.push(removal);
  try{
    localStorage.setItem(KEY_QUEUE,JSON.stringify(other));
  }catch{
    alert("端末に取消・削除を保存できませんでした。空き容量を確認してください。");
    return false;
  }
  r.cancelled=true;
  r.cancelledAt=now();
  r.cancelledBy=reason;
  sendQueue=other;
  save();
  render();
  processQueue();
  return true;
}
function cancelLast(){
  const r=records.find(item=>!item.cancelled);
  if(!r){$("status").textContent="キャンセルする登録データがありません";return;}
  if(!removeRecord(r,"キャンセル"))return false;
  $("status").textContent="直前の「"+r.value+"」を取り消しました";
  return true;
}
function deleteNumber(){const input=$("deleteNumberInput");if(!input)return;const target=parseNumber(input.value.trim());if(!target||target==="MURI"||target==="CANCEL"){alert(cfg.mode==="EKIDEN"?"削除する駅伝番号を 125-3 の形式で入力してください。":"削除するナンバーを1～99999で入力してください。");input.focus();return;}const i=records.findIndex(r=>!r.cancelled&&String(r.value)===String(target)&&(!r.event||r.event===cfg.event)&&(!r.point||r.point===cfg.point));if(i<0){$("status").textContent=`「${target}」は現在のアプリ内登録にありません`;input.select();return;}const r=records[i],lapText=r.mode==="EKIDEN_LAP"&&r.lap?`（${r.lap}区通過${r.invalidGap?"・重複":""}）`:r.mode==="RELAY"&&r.lap?`（${r.lap}周目${r.invalidGap?"・重複":""}）`:"";if(!confirm(`「${target}」${lapText}を削除しますか？\n\n最も新しい登録1件だけを削除します。\nこの操作は元に戻せません。`))return;
  if(!removeRecord(r,"番号指定削除"))return;
  input.value="";
  $("status").textContent="「"+target+"」"+lapText+"を削除しました";
  input.focus();
}
function processQueue(){return window.v31ReliableSend?.();}
function registerManual(){if(listening)stopRecognition();const v=parseNumber($("numberInput").value.trim());if(v==="CANCEL"){cancelLast();$("numberInput").value="";return}if(!v){const input=$("numberInput");if(!input.value.trim())return;input.value="";input.dispatchEvent(new Event("input",{bubbles:true}));let notice=document.getElementById("v31InvalidNotice");if(!notice){notice=document.createElement("div");notice.id="v31InvalidNotice";notice.setAttribute("role","status");notice.style.cssText="color:#b91c1c;font-size:14px;font-weight:bold;position:absolute;bottom:100%;left:0;background:#fff;padding:4px;z-index:10;pointer-events:none";const parent=input.parentElement;parent.style.position="relative";parent.appendChild(notice);}notice.textContent=cfg.mode==="EKIDEN"?"無効な駅伝番号":"無効な番号（1～99999）";notice.hidden=false;clearTimeout(notice._timer);notice._timer=setTimeout(()=>{notice.hidden=true;},1500);return}add(v==="MURI"?"ムリ":v,v!=="MURI",$("numberInput").value.trim(),0,0,"手入力");v31PlaySound(v==="MURI"?"muri":"register");$("numberInput").value="";if(!$("numberInput").readOnly){try{$("numberInput").focus({preventScroll:true});}catch{$("numberInput").focus();}}}

function recognitionQuality(conf){
  const n=Number(conf)||0;
  if(!n)return {label:"確信度なし",mark:"△"};
  if(n>=0.75)return {label:"良好 "+Math.round(n*100)+"%",mark:"●"};
  if(n>=0.45)return {label:"注意 "+Math.round(n*100)+"%",mark:"△"};
  return {label:"低い "+Math.round(n*100)+"%",mark:"⚠"};
}
function runMicTest(){
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  const state=$("v31MicState"),quality=$("v31Quality"),result=$("v31MicTestResult"),btn=$("v31MicTestBtn");
  if(!SR){state.textContent="非対応";quality.textContent="⚠";result.textContent="このブラウザでは音声認識を使用できません。";return;}
  if(listening){result.textContent="本番音声受付を停止してから端末テストしてください。";return;}
  const test=new SR();test.lang="ja-JP";test.interimResults=false;test.continuous=false;test.maxAlternatives=5;
  let started=0;
  btn.disabled=true;state.textContent="待機中";quality.textContent="—";result.textContent="「1234」など、実際のゼッケン番号のように読み上げてください。";
  test.onspeechstart=()=>{started=Date.now();state.textContent="音声検知";};
  test.onresult=e=>{const resultSet=e.results[0],best=chooseBibAlternative(resultSet),alt=best||resultSet[0],raw=best?best.raw:alt.transcript,conf=Number(best?best.confidence:alt.confidence)||0,v=best?best.value:parseNumber(raw),q=recognitionQuality(conf),delay=started?Date.now()-started:0;micTestPassed=!!v;state.textContent=v?"認識OK":"認識注意";quality.textContent=q.mark+" "+q.label;result.textContent=v?`認識：「${raw}」 → ナンバー ${v} ／ 認識時間 約${delay}ms`:`認識：「${raw}」 → ナンバー化できませんでした`;};
  test.onerror=e=>{state.textContent="エラー";quality.textContent="⚠";result.textContent="音声認識エラー："+e.error;};
  test.onend=()=>{btn.disabled=false;renderStartFlow();};
  try{test.start();}catch(e){btn.disabled=false;state.textContent="開始失敗";result.textContent="音声テストを開始できませんでした。";}
}


function setPackExpectedCount(n){
  packExpectedCount=Number(n)||0;
  document.querySelectorAll("[data-pack-count]").forEach(b=>b.classList.toggle("on",Number(b.dataset.packCount)===packExpectedCount));
  const e=$("v31PackExpected");if(e)e.textContent=packExpectedCount?(packExpectedCount>=5?"5人以上":packExpectedCount+"人"):"未指定";
}
function renderPackCountControls(){
  const row=$("v31PackCountRow");if(row)row.hidden=!packMode;
  setPackExpectedCount(packExpectedCount);
}

function showGapFill(count,captureTs){
  pendingGapCount=Math.max(0,Number(count)||0);pendingGapCaptureTs=Number(captureTs)||Date.now();
  const box=$("v31GapFill"),txt=$("v31GapFillText");if(!box||!txt)return;
  box.hidden=pendingGapCount<1;txt.textContent=`人数抜け：${pendingGapCount}人`;
}
function clearGapFill(){pendingGapCount=0;pendingGapCaptureTs=0;const b=$("v31GapFill");if(b)b.hidden=true;}
function fillGapWithMuri(){
  if(pendingGapCount<1)return;
  const n=pendingGapCount,base=pendingGapCaptureTs||Date.now();
  for(let i=0;i<n;i++)add("ムリ",false,"集団人数抜け補完",base+i*250,0);
  $("status").textContent=`人数抜け ${n}人を「ムリ」で補完しました`;
  clearGapFill();
}

function warnPackCountMismatch(expected,actual,values,captureTs){
  if(!expected)return;
  const shortage=expected>=5?actual<5:actual<expected;
  if(!shortage)return;
  const missing=expected>=5?Math.max(1,5-actual):Math.max(0,expected-actual);showGapFill(missing,captureTs);
  const box=$("v31Flash"),no=$("v31FlashNo"),meta=$("v31FlashMeta");if(box&&no&&meta){
    clearTimeout(flashTimer);box.className="v31Flash show warn";
    no.style.fontSize="min(20vw,105px)";no.textContent=values.join(" → ")||"—";
    meta.textContent=`⚠ 人数抜け疑い：見えた ${expected>=5?"5+":expected}人 ／ 認識 ${actual}人`;
    flashTimer=setTimeout(()=>{box.className="v31Flash";no.style.fontSize="";},1800);
  }
  const s=$("status");if(s)s.textContent=`⚠ 集団の人数抜け疑い：想定 ${expected>=5?"5+":expected}人、認識 ${actual}人`;
}

function parsePackNumbers(raw){
  const normalized=(raw||"").normalize("NFKC").replace(/[、，,／/・]+/g," ").trim();
  if(!normalized)return [];
  const chunks=normalized.split(/\s+/).filter(Boolean);
  const vals=[];
  for(const chunk of chunks){const v=parseNumber(chunk);if(v&&v!=="MURI"&&v!=="CANCEL")vals.push(v);}
  return vals;
}
function addPack(values,rawSpeech,captureTs,confidence=0){
  const unique=[];
  for(const v of values){if(v&&!unique.includes(v))unique.push(v);}
  if(unique.length<2)return false;
  const base=Number(captureTs)||Date.now();
  unique.forEach((v,i)=>add(v,true,rawSpeech,base+i*250,confidence,"音声認識"));
  flashPackAccepted(unique,confidence);
  warnPackCountMismatch(packExpectedCount,unique.length,unique,base);
  packExpectedCount=0;renderPackCountControls();
  $("status").textContent=`集団受付：${unique.length}人（${unique.join("・")}）`;
  return true;
}
function chooseBibAlternative(result){
  const alts=[];
  const limit=Math.min(result.length||0,5);
  for(let i=0;i<limit;i++){
    const a=result[i],raw=String(a.transcript||"").trim(),confidence=Number(a.confidence)||0;
    let value=parseNumber(raw);
    // 万台大会では音声側が 20001→2001/21 のように0を落とすことがある。
    // 受付番号帯が10,000以上と確定している時だけ、安全側に限定して0補完候補を作る。
    if(!value && cfg.bibRange==="MAN"){
      const n=digitTextToNumber(normalizeSpeech(raw)) ?? kanaDigitsToNumber(normalizeSpeech(raw));
      if(n>=1&&n<=9999){
        const s=String(n), candidates10k=[];
        for(let z=1;z<=5-s.length;z++){
          const v=Number(s[0]+"0".repeat(z)+s.slice(1));
          if(v>=10000&&v<=99999)candidates10k.push(v);
        }
        if(candidates10k.length)value=String(candidates10k[candidates10k.length-1]);
      }
    }
    if(!value)continue;
    let score=confidence;
    const normalizedRaw=raw.normalize("NFKC").replace(/\\s+/g,"");
    if(value==="MURI"||value==="CANCEL")score+=2;
    if(/^\\d{1,5}$/.test(normalizedRaw))score+=0.35;
    if(/[0-9０-９]/.test(raw))score+=0.15;
    // 「二万一」「2万1」など、音声エンジンが万単位を返した候補は5桁ゼッケンとして強く優先。
    // 単なる2001を20001へ推測変換はしない（誤補正防止）。
    const explicitMan=/万|まん|マン/.test(raw);
    if(explicitMan && /^\\d{5}$/.test(String(value)))score+=1.25;
    alts.push({raw,value,confidence,score,index:i,explicitMan});
  }
  if(!alts.length)return null;
  alts.sort((a,b)=>b.score-a.score||a.index-b.index);
  return alts[0];
}

function startRecognition(){
 const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
 if(!SR){alert("音声認識非対応です");return;}
 const rec=new SR();recognition=rec;rec.lang="ja-JP";rec.interimResults=false;rec.continuous=true;rec.maxAlternatives=5;
 let processed=new Set(), fatal=false, startedAt=0;
 const valid=()=>listening&&recognition===rec;
 rec.onstart=()=>{if(!valid())return;processed.clear();startedAt=Date.now();$("status").textContent="連続音声受付中";};
 rec.onaudiostart=()=>{if(valid())speechCandidateTs=Date.now();};
 rec.onspeechstart=()=>{if(valid())rec._speechStartTs=Date.now();};
 function accept(result){const best=chooseBibAlternative(result);const alt=best||result[0];const confidence=Number(best?best.confidence:alt.confidence)||0;const captureTs=recognition._speechStartTs||speechCandidateTs||Date.now();recognition._speechStartTs=0;speechCandidateTs=0;lastRecognitionConfidence=confidence;lastRecognitionDelayMs=Math.max(0,Date.now()-captureTs);const t=best?best.raw:alt.transcript;showRecognitionRaw(t);
if(packMode){const pack=parsePackNumbers(t);if(pack.length>=2){addPack(pack,t,captureTs,confidence);return;}if(packExpectedCount>=2&&pack.length===1){add(pack[0],true,t,captureTs,confidence,"音声認識");warnPackCountMismatch(packExpectedCount,1,pack,captureTs);packExpectedCount=0;renderPackCountControls();return;}}
const v=best?best.value:parseNumber(t);if(v==="CANCEL")v31ConfirmCancel();else if(v==="MURI")add("ムリ",false,t,captureTs,confidence,"音声認識");else if(v)add(v,true,t,captureTs,confidence,"音声認識");else $("status").textContent=`認識できません：「${t}」`;}
 rec.onresult=e=>{if(!valid())return;for(let i=e.resultIndex;i<e.results.length;i++){if(!valid())break;const result=e.results[i];if(!result.isFinal||processed.has(i))continue;processed.add(i);accept(result);}};
 rec.onerror=e=>{if(!valid())return;speechCandidateTs=0;rec._speechStartTs=0;fatal=["not-allowed","service-not-allowed","audio-capture","language-not-supported"].includes(e.error);if(e.error!=="aborted")$("status").textContent="音声認識エラー："+e.error;if(fatal)stopRecognition();};
 rec.onend=()=>{if(!valid()||fatal)return;processed.clear();rec._speechStartTs=0;speechCandidateTs=0;clearTimeout(restartTimer);$("status").textContent="音声認識 再接続中";restartTimer=setTimeout(()=>{if(!valid())return;try{rec.start();}catch{stopRecognition();$("status").textContent="音声を再開してください";}},Date.now()-startedAt<500?500:80);};
 listening=true;render();try{rec.start();}catch{stopRecognition();}
}
function stopRecognition(){listening=false;clearTimeout(restartTimer);const rec=recognition;recognition=null;speechCandidateTs=0;try{rec&&rec.abort()}catch{}render();}
function fillSettings(){if($("sKeySound"))$("sKeySound").checked=cfg.keySound!==false;$("sEvent").value=cfg.event==="大会名未設定"?"":cfg.event;$("sDate").value=cfg.date;$("sMode").value=cfg.mode;if($("sBibRange"))$("sBibRange").value=cfg.bibRange||"MIXED";$("sPoint").value=cfg.point==="地点未設定"?"":cfg.point;$("sStaff").value=cfg.staff;$("sTop").value=cfg.top;$("sRelayGap").value=cfg.relayGap;$("sEndpoint").value=cfg.endpoint;$("sSheetId").value=cfg.sheetId||"";const rw=$("relayGapWrap");if(rw)rw.hidden=!["RELAY","EKIDEN_LAP"].includes(cfg.mode);const cs=$("connectionStatus");if(cs)cs.textContent=cfg.sheetName?`現在の保存先：${cfg.sheetName}`:"";}
function saveSettings(){if($("sKeySound"))cfg.keySound=$("sKeySound").checked;cfg.event=$("sEvent").value||"大会名未設定";cfg.date=$("sDate").value;cfg.mode=$("sMode").value;cfg.bibRange=$("sBibRange")?.value||"MIXED";cfg.point=$("sPoint").value||"地点未設定";cfg.staff=$("sStaff").value;cfg.top=$("sTop").value;cfg.relayGap=Math.max(1,Math.min(60,Number($("sRelayGap").value)||1));cfg.endpoint=$("sEndpoint").value.trim();cfg.sheetId=$("sSheetId").value.trim();cfg.sheetName="";save();$("settingsPanel").hidden=true;render();processQueue();}
function clearRecords(){if(!confirm("この端末の登録データを全て消去します。No.も1から再開します。よろしいですか？"))return;records=[];sendQueue=sendQueue.filter(item=>item.action==="RECORD_REMOVE_V13");seqCounter=0;lastSpeech="—";save();render();}
async function testDestination(){
  const status=$("connectionStatus"), button=$("testConnectionBtn");
  const endpoint=$("sEndpoint").value.trim();
  if(!endpoint){status.textContent="❌ Google Apps Script URLを入力してください";return;}
  if(!navigator.onLine){status.textContent="❌ オフラインです";return;}
  button.disabled=true;
  status.textContent="GAS の受領確認を確認中…";
  try{
    await window.v31CheckRecordTransport(endpoint);
    status.textContent="✅ V13 の一括送信・取消・削除の受領確認に対応しています。";
  }catch{
    status.textContent="❌ V13 の受領確認を確認できません。GAS URL・公開設定・デプロイ版を確認してください。";
  }finally{
    button.disabled=false;
  }
}

// Optional manual keypad. Default OFF; standard device keyboard remains available.
(function initV31Keypad(){
  const toggle=$("v31KeypadToggle"),pad=$("v31Keypad"),input=$("numberInput");
  if(!toggle||!pad||!input)return;
  let active=false;
  function setActive(on){
    active=!!on;pad.hidden=!active;toggle.setAttribute("aria-expanded",String(active));
    toggle.innerHTML=active?"🔢<span>テンキー</span><span>閉じる</span>":"🔢<span>テンキー</span><span>開く</span>";
    input.readOnly=active;
    if(active)input.blur();
  }
  const style=document.createElement("style");
  style.textContent=".manual:has(.v31Keypad:not([hidden])){overflow-anchor:none}.v31Keypad,.v31KeypadGrid,.v31KeypadGrid button{touch-action:none!important;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}";
  document.head.appendChild(style);
  pad.addEventListener("touchmove",e=>{if(active&&e.cancelable)e.preventDefault();},{passive:false});
  pad.addEventListener("mousedown",e=>{if(active)e.preventDefault();});
  setActive(true); // Direct-entry-first: keypad visible on opening the app.
  toggle.addEventListener("click",()=>setActive(!active));
  pad.querySelectorAll("[data-v31-key]").forEach(button=>{
  const key=button.getAttribute("data-v31-key");
  const enter=()=>{
    if(listening)stopRecognition();
    if(key==="back"){input.value=input.value.slice(0,-1);v31PlaySound("back");}
    else if(input.value.length<12){input.value+=key;v31PlaySound("digit");}
    input.dispatchEvent(new Event("input",{bubbles:true}));
  };
  if(/^[0-9]$/.test(key)&&window.PointerEvent){
    button.addEventListener("pointerdown",e=>{if(e.button!==0||!e.isPrimary)return;e.preventDefault();enter();});
    button.addEventListener("click",e=>{e.preventDefault();if(e.detail===0&&!e.pointerType)enter();});
  }else button.addEventListener("click",enter);
  });
  $("v31KeypadClear")?.addEventListener("click",()=>{input.value="";input.dispatchEvent(new Event("input",{bubbles:true}));});
})();
function v31ConfirmCancel(){
  const r=records.find(r=>!r.cancelled);
  if(!r){$("status").textContent="キャンセルする登録データがありません";return;}
  const id=r.id;
  if(!window.confirm("直前の「"+r.value+"」を取り消しますか？\n\nOK：取消実行\nキャンセル：手入力に戻る"))return;
  if(records.find(r=>!r.cancelled)?.id!==id){$("status").textContent="直前の記録が変わったため取消を中止しました";return;}
  if(cancelLast())v31PlaySound("cancel");
}
function v31RestoreInputView(){
  const panel=document.querySelector(".manual");
  if(!panel)return;
  const isIOS=/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
  const align=()=>{
    const sticky=document.querySelector(".mainPanel .timeBar");
    const vv=window.visualViewport;
    const viewportTop=isIOS&&vv?vv.offsetTop:0;
    const root=document.scrollingElement||document.documentElement;
    const needed=Math.max(0,Math.ceil(panel.getBoundingClientRect().top+window.pageYOffset-(sticky?.getBoundingClientRect().height||64)-16-viewportTop));
    if(needed>root.scrollHeight-root.clientHeight){let spacer=document.getElementById("v31ReturnScrollSpace");if(!spacer){spacer=document.createElement("div");spacer.id="v31ReturnScrollSpace";spacer.style.pointerEvents="none";document.body.appendChild(spacer);}spacer.style.height=(spacer.offsetHeight+needed-(root.scrollHeight-root.clientHeight)+8)+"px";}
    const clearance=(sticky?.getBoundingClientRect().height||64)+16+viewportTop;
    const delta=panel.getBoundingClientRect().top-clearance;
    if(Math.abs(delta)>2)window.scrollTo(0,Math.max(0,window.pageYOffset+delta));
  };
  requestAnimationFrame(()=>requestAnimationFrame(align));
  if(isIOS){setTimeout(align,120);setTimeout(align,380);}
}
$("v31ReturnViewBtn")?.addEventListener("click",()=>{document.activeElement?.blur?.();v31RestoreInputView();});
$("v31ManualStartBtn")?.addEventListener("click",()=>{if(!(cfg.event&&cfg.point&&cfg.staff)){$("status").textContent="大会・地点・担当者を設定してください";return;}if(listening)stopRecognition();if(!fieldLock){fieldLock=true;save();renderFieldLock();}setRaceLiveMode(true);$("status").textContent="本番モード開始：手入力で受付できます";v31RestoreInputView();});
$("voiceBtn").addEventListener("click",()=>listening?stopRecognition():startRaceReception());
$("packModeBtn")?.addEventListener("click",()=>{packMode=!packMode;if(!packMode)packExpectedCount=0;save();render();});
document.querySelectorAll("[data-pack-count]").forEach(b=>b.addEventListener("click",()=>setPackExpectedCount(Number(b.dataset.packCount))));
$("v31MicTestBtn")?.addEventListener("click",runMicTest);
$("v31FieldLockBtn")?.addEventListener("click",()=>{toggleFieldLock();renderStartFlow();});
$("v31QuickUndoBtn")?.addEventListener("click",quickUndoLatest);
$("v31GapFillBtn")?.addEventListener("click",fillGapWithMuri);
$("v31GapDismissBtn")?.addEventListener("click",()=>{clearGapFill();$("status").textContent="人数抜け補完を見送りました";});
$("v31ExitRaceBtn")?.addEventListener("click",()=>{if(!confirm("本番モードを終了しますか？\n受付データは消えません。"))return;stopRecognition();setRaceLiveMode(false);});
window.addEventListener("online",renderStartFlow);window.addEventListener("offline",renderStartFlow);(function bindV31Register(){const button=$("registerBtn");if(window.PointerEvent){let lastPointer=-Infinity;button.addEventListener("pointerdown",e=>{if(e.button!==0||!e.isPrimary||button.disabled)return;e.preventDefault();lastPointer=performance.now();registerManual();});button.addEventListener("click",e=>{e.preventDefault();if(e.detail===0&&!e.pointerType&&!button.disabled&&performance.now()-lastPointer>800)registerManual();});}else button.addEventListener("click",registerManual);})();$("v31StandardRegister")?.addEventListener("click",registerManual);$("numberInput").addEventListener("keydown",e=>{if(e.key==="Enter")registerManual()});$("muriBtn").addEventListener("click",()=>{add("ムリ",false,"ボタン",0,0,"ボタン");});$("cancelLastBtn").addEventListener("click",()=>{v31ConfirmCancel();});$("deleteNumberBtn").addEventListener("click",deleteNumber);$("deleteNumberInput").addEventListener("keydown",e=>{if(e.key==="Enter")deleteNumber()});$("manModeBtn")?.addEventListener("click",()=>{});$("settingsBtn").addEventListener("click",()=>{if(listening)stopRecognition();if(raceLiveMode)setRaceLiveMode(false);fillSettings();$("settingsPanel").hidden=false});$("closeSettings").addEventListener("click",()=>$("settingsPanel").hidden=true);$("saveSettings").addEventListener("click",saveSettings);$("clearRecordsBtn").addEventListener("click",clearRecords);$("testConnectionBtn").addEventListener("click",testDestination);$("sMode").addEventListener("change",()=>{const rw=$("relayGapWrap");if(rw)rw.hidden=!["RELAY","EKIDEN_LAP"].includes($("sMode").value);});window.addEventListener("online",()=>{render();(window.v31ReliableSend?window.v31ReliableSend():processQueue());});window.addEventListener("offline",render);setInterval(refreshClock,500);window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();deferredInstall=e;$("installBtn").hidden=false});$("installBtn").addEventListener("click",async()=>{if(deferredInstall){deferredInstall.prompt();await deferredInstall.userChoice;deferredInstall=null;$("installBtn").hidden=true}});if("serviceWorker" in navigator){
  let swReloading=false;
  navigator.serviceWorker.addEventListener("controllerchange",()=>{
    if(swReloading)return;
    swReloading=true;
    location.reload();
  });
  navigator.serviceWorker.register("sw.js?v=31prod21r2",{updateViaCache:"none"}).then(reg=>{
    reg.update().catch(()=>{});
    document.addEventListener("visibilitychange",()=>{
      if(document.visibilityState==="visible")reg.update().catch(()=>{});
    });
    window.addEventListener("pageshow",()=>reg.update().catch(()=>{}));
  }).catch(()=>{});
}
load();window.deleteNumber=deleteNumber;

// =====================================================
// V30：大会別記録スプレッドシート自動作成
// =====================================================
(function setupV30(){
  const VERSION_TEXT="LAP NUMBER　V＝３１";
  const MASTER_ID_KEY="taikai_voice_shared_master_id_v1";

  const style=document.createElement("style");
  style.textContent=`
    .eventDate::before{content:"${VERSION_TEXT}"!important}
    .dialog h2::after{content:"${VERSION_TEXT}"!important}
    .v30CreateBox{border:1px solid #7bb993;background:#f5fbf7;border-radius:11px;padding:11px;margin:4px 0 14px}
    .v30CreateTitle{font-size:17px;font-weight:900;color:#176b36;margin-bottom:6px}
    .v30CreateHint{font-size:11px;color:#667085;line-height:1.45;margin:4px 0 8px}
    .v30CreateBtn{width:100%;min-height:46px;border:0;border-radius:9px;background:#176b36;color:#fff;font-weight:900;font-size:16px;padding:8px}
    .v30CreateBtn:disabled{opacity:.55}
    .v30CreateStatus{font-size:12px;color:#667085;margin-top:7px;line-height:1.45;overflow-wrap:anywhere}
  `;
  document.head.appendChild(style);

  const sharedBox=document.getElementById("sharedMasterId")?.closest(".eventProfileBox");
  if(!sharedBox)return;

  const box=document.createElement("div");
  box.className="v30CreateBox";
  box.innerHTML=`
    <div class="v30CreateTitle">新規大会作成</div>
    <div class="v30CreateHint">大会名・開催日・方式を入力して実行すると、記録用スプレッドシートを自動作成して共有大会マスタへ登録します。保存先IDの手入力は不要です。同じ「年＋大会名」が既にある場合は新規作成しません。</div>
    <button type="button" id="createEventSpreadsheetV30" class="v30CreateBtn">新規大会＋記録シートを作成</button>
    <div id="createEventStatusV30" class="v30CreateStatus"></div>
  `;
  const topLabel=document.getElementById("sTop")?.closest("label");
  // 大会基本情報の入力直後に新規大会作成ボタンを置く。
  if(topLabel?.parentNode)topLabel.insertAdjacentElement("afterend",box);
  else sharedBox.parentNode.insertBefore(box,sharedBox);

  // V31: use GAS JSONP response to confirm CREATE_EVENT.
  async function createEventViaGet(params){
    const endpoint=(document.getElementById("sEndpoint")?.value||cfg.endpoint||"").trim();
    if(!endpoint)throw new Error("Google Apps Script URLが未設定です");
    const url=new URL(endpoint);
    if(url.protocol!=="https:"||url.hostname!=="script.google.com")throw new Error("GAS URLが不正です");
    const callback="lapCreate_"+Date.now()+"_"+Math.random().toString(36).slice(2);
    for(const [key,value] of Object.entries(params))url.searchParams.set(key,String(value??""));
    url.searchParams.set("callback",callback);
    return new Promise((resolve,reject)=>{
      const script=document.createElement("script");
      let timer;
      const cleanup=()=>{clearTimeout(timer);script.remove();delete window[callback];};
      window[callback]=result=>{cleanup();if(result?.ok===true&&String(result.sheetId||"").trim())resolve(result);else reject(new Error(result?.error||"GASから保存先IDが返りませんでした"));};
      script.onerror=()=>{cleanup();reject(new Error("GASの応答を取得できません。共有大会マスタを確認してから再試行してください"));};
      timer=setTimeout(()=>{cleanup();reject(new Error("応答待ち時間超過。共有大会マスタを確認してから再試行してください"));},90000);
      script.src=url.toString();document.head.appendChild(script);
    });
  }

  async function createEventSpreadsheetV30(){
    const btn=document.getElementById("createEventSpreadsheetV30");
    const status=document.getElementById("createEventStatusV30");
    const event=(document.getElementById("sEvent")?.value||"").trim();
    const date=document.getElementById("sDate")?.value||"";
    const mode=document.getElementById("sMode")?.value||"MARATHON";
    const year=Number((date||"").slice(0,4))||Number(document.getElementById("profileYear")?.value)||new Date().getFullYear();
    const masterId=(document.getElementById("sharedMasterId")?.value||localStorage.getItem(MASTER_ID_KEY)||"").trim();
    const endpoint=(document.getElementById("sEndpoint")?.value||cfg.endpoint||"").trim();

    if(!event){alert("大会名を入力してください。");return;}
    if(!date){alert("開催日を入力してください。");return;}
    if(!masterId){alert("共有マスタ スプレッドシートIDを入力してください。");return;}
    if(!endpoint){alert("Google Apps Script URLを入力してください。");return;}
    if(!navigator.onLine){alert("オフラインのため新規大会を作成できません。");return;}

    const cleanEvent=event.replace(new RegExp("^"+year+"[ _　-]*"),"").trim()||event;
    const filename=`${year}_${cleanEvent}_記録データ`;
    const relayGap=(document.getElementById("sRelayGap")?.value||"").trim();
    if(!confirm(`${filename}\n\n記録用スプレッドシートを新規作成し、共有大会マスタへ登録します。\nよろしいですか？`))return;

    btn.disabled=true;
    status.textContent="新規大会を作成中… Googleドライブと共有大会マスタを確認しています。";
    try{
      const res=await createEventViaGet({
        action:"CREATE_EVENT",
        masterId,
        year:String(year),
        event,
        date,
        mode,
        relayGap,
        endpoint
      });
      if(document.getElementById("profileYear"))document.getElementById("profileYear").value=year;
      if(document.getElementById("sharedYear"))document.getElementById("sharedYear").value=year;
      localStorage.setItem(MASTER_ID_KEY,masterId);
      localStorage.setItem("lap_number_active_master_id",masterId);
      document.getElementById("sSheetId").value=String(res.sheetId).trim();
      status.textContent=`✅ ${res.sheetName||filename} ${res.exists?"既存大会を確認しました":"作成完了しました"}。保存先IDを設定しました。「設定を保存」を押してください。`;
    }catch(e){
      status.textContent=`❌ 大会作成の成功を確認できませんでした：${e.message||e}。共有大会マスタID・GAS URL・通信状態を確認してください。`;
    }finally{
      btn.disabled=false;
    }
  }

  document.getElementById("createEventSpreadsheetV30").addEventListener("click",createEventSpreadsheetV30);
})();
