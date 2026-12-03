// =====================================================
// V30安定化：受付データ送信をJSONP ACK方式へ変更
// ・Apps Scriptが実際に登録成功した時だけ送信キューから削除
// ・通信失敗／タイムアウト時はキューを保持して自動再送
// ・同一記録IDの再送はApps Script側で重複登録を防止
// =====================================================
(function setupReliableRecordTransport(){
  let sending=false;
  function payload(item){const masterId=(document.getElementById('sharedMasterId')?.value||localStorage.getItem('lap_number_active_master_id')||localStorage.getItem('lap_number_shared_master_id')||localStorage.getItem('taikai_voice_shared_master_id_v1')||'').trim();const date=String(item.date||cfg.date||'');const year=date.slice(0,4)||String(new Date().getFullYear());return {...item,inputType:item.inputType||(item.recognized?'音声認識':'ボタン'),sheetId:item.sheetId||cfg.sheetId||'',masterId,year,event:String(item.event||cfg.event||''),date,mode:String(item.mode||cfg.mode||''),relayGap:String(cfg.relayGap||''),endpoint:String(cfg.endpoint||''),action:'RECORD_ADD'};}
  // V13 candidate: preserve queue until explicit acknowledgement.
  let retryAt=0, serial=0;
  const routes=new WeakMap();
  function route(item){if(!routes.has(item))routes.set(item,payload(item));return routes.get(item);}
  function destination(r){return JSON.stringify([r.sheetId||'',r.masterId||'',r.year||'',r.event||'',r.date||'',r.point||'',r.mode||'',r.endpoint||'']);}
  async function request(endpoint,action,items){
    const cb='v13ack_'+Date.now()+'_'+(++serial);
    const url=endpoint+'?action='+action+'&callback='+cb+(items?'&payload='+encodeURIComponent(JSON.stringify(items)):'');
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),15000);
    try {
      const res=await fetch(url,{credentials:'omit',redirect:'follow',cache:'no-store',signal:controller.signal});
      if(!res.ok)throw Error('HTTP '+res.status);
      const body=(await res.text()).trim(),prefix=cb+'(';
      if(!body.startsWith(prefix)||!body.endsWith(');'))throw Error('ACK format');
      return JSON.parse(body.slice(prefix.length,-2));
    }finally{clearTimeout(timer);}
  }
  const capabilities=new Map();
  async function capability(endpoint){
    if(capabilities.get(endpoint)===true)return true;
    const r=await request(endpoint,'BATCH_CAPABILITY_V13');
    if(r.ok&&r.version==='V13'&&r.batch===true){capabilities.set(endpoint,true);return true;}
    if(r.ok===false && /unknown|unsupported|不明|未対応/i.test(String(r.error||r.message||'')))return false;
    throw Error('GAS capability unconfirmed');
  }
  async function drain(){
    if(sending||!sendQueue.length||!cfg.endpoint||!navigator.onLine||Date.now()<retryAt)return;
    sending=true;
    try{
      while(sendQueue.length&&navigator.onLine){
        const first=route(sendQueue[0]), batch=[];
        for(const item of sendQueue.slice(0,10)){
          const p=route(item);
          if(destination(p)!==destination(first))break;
          if(batch.length&&encodeURIComponent(JSON.stringify([...batch,p])).length>6500)break;
          batch.push(p);
        }
        if(!await capability(first.endpoint)){
          // Legacy compatibility only after explicit unsupported response.
          await fetch(first.endpoint,{method:'POST',mode:'no-cors',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify(first)});
          sendQueue=sendQueue.filter(x=>String(x.id)!==String(first.id));save();render();continue;
        }
        const r=await request(first.endpoint,'RECORD_BATCH_V13',batch);
        if(!r.ok||r.version!=='V13'||!Array.isArray(r.ids)||!batch.every(x=>r.ids.includes(String(x.id))))throw Error(r.error||'ACK mismatch');
        const ids=new Set(batch.map(x=>String(x.id)));
        sendQueue=sendQueue.filter(x=>!ids.has(String(x.id)));save();render();
      }
    }catch(e){retryAt=Date.now()+3000;console.warn('V13 queue retained',e);}
    finally{sending=false;}
  }
  // restore.js が先に定義した processQueue もここで一本化する。
  // 2本の送信処理が同じsendQueueをshiftすると未送信レコードを飛ばす競合が起きるため。
  processQueue=drain;
  window.v31ReliableSend=drain;
  window.v31ProcessQueue=drain;
  setInterval(()=>{if(sendQueue.length&&navigator.onLine)drain();},250);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)drain();});
  window.addEventListener('focus',drain);
  setTimeout(drain,100);
})();
