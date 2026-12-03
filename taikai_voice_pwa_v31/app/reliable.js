// 受領確認を受けた操作だけを端末の送信キューから除く。
(function setupReliableRecordTransport(){
  const ADD="RECORD_BATCH_V13", REMOVE="RECORD_REMOVE_V13";
  const capabilities=new Set();
  let sending=false, retryAt=0, serial=0;

  function destination(item){
    return JSON.stringify([item.endpoint,item.sheetId,item.masterId,item.year,item.event,item.date,item.point,item.mode]);
  }

  function adoptLegacyDestination(item){
    if(item.endpoint!=null) return false;
    const date=String(item.date||cfg.date||"");
    Object.assign(item,{
      endpoint:String(cfg.endpoint||"").trim(),
      sheetId:item.sheetId??cfg.sheetId??"",
      masterId:recordMasterId(),
      relayGap:cfg.relayGap,
      date
    });
    if(!item.endpoint){delete item.endpoint;return false;}
    return true;
  }

  function payload(item){
    const {id,endpoint,sheetId,masterId,relayGap,event,date,point,mode,staff,time,value,
      recognized,inputType,lap,duplicate,duplicateType,suspiciousRepeat}=item;
    const year=String(date||"").slice(0,4)||String(new Date().getFullYear());
    return {id:String(id||""),endpoint,sheetId,masterId,year,relayGap,event,date,point,mode,
      staff,time,value,recognized,inputType,lap,duplicate,duplicateType,suspiciousRepeat};
  }

  async function request(endpoint,action,items){
    const cb="v13ack_"+Date.now()+"_"+(++serial);
    const url=new URL(endpoint);
    url.searchParams.set("action",action);
    url.searchParams.set("callback",cb);
    if(items)url.searchParams.set("payload",JSON.stringify(items));
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),15000);
    try{
      const res=await fetch(url.toString(),{credentials:"omit",redirect:"follow",cache:"no-store",signal:controller.signal});
      if(!res.ok)throw Error("HTTP "+res.status);
      const body=(await res.text()).trim(), prefix=cb+"(";
      if(!body.startsWith(prefix)||!body.endsWith(");"))throw Error("ACK format");
      return JSON.parse(body.slice(prefix.length,-2));
    }finally{clearTimeout(timer);}
  }

  async function checkCapability(endpoint, fresh=false){
    if(!fresh&&capabilities.has(endpoint))return;
    if(fresh)capabilities.delete(endpoint);
    const response=await request(endpoint,"BATCH_CAPABILITY_V13");
    if(!response.ok||response.version!=="V13"||response.batch!==true||response.remove!==true){
      throw Error("V13 record and removal ACK required");
    }
    capabilities.add(endpoint);
  }

  function nextOperation(){
    const removal=sendQueue.find(item=>item.action===REMOVE);
    const first=removal||sendQueue[0];
    const data=payload(first);
    const operation={action:removal?REMOVE:ADD,items:[first],data:[data],endpoint:data.endpoint};
    if(removal){
      const {id,sheetId,masterId,year,event,date,point,mode,relayGap,endpoint}=data;
      operation.data=[{id,sheetId,masterId,year,event,date,point,mode,relayGap,endpoint}];
      return operation;
    }
    for(const item of sendQueue.slice(1,10)){
      const entry=payload(item);
      if(destination(entry)!==destination(data))break;
      if(encodeURIComponent(JSON.stringify([...operation.data,entry])).length>6500)break;
      operation.items.push(item);
      operation.data.push(entry);
    }
    return operation;
  }

  async function drain(){
    if(sending||!sendQueue.length||!navigator.onLine||Date.now()<retryAt)return;
    sending=true;
    try{
      while(sendQueue.length&&navigator.onLine){
        if(sendQueue.map(adoptLegacyDestination).some(Boolean))save();
        const operation=nextOperation();
        if(!operation.endpoint)return;
        await checkCapability(operation.endpoint);
        if(!navigator.onLine)break;
        if(operation.items.some(item=>!sendQueue.includes(item)))continue;
        const response=await request(operation.endpoint,operation.action,operation.data);
        if(!response.ok||response.version!=="V13"||!Array.isArray(response.ids)||
          !operation.data.every(item=>response.ids.includes(item.id)))throw Error("ACK mismatch");
        const acknowledged=new Set(operation.items);
        const previous=sendQueue;
        sendQueue=previous.filter(item=>!acknowledged.has(item));
        try{save();}catch(error){sendQueue=previous;throw error;}
        render();
      }
    }catch(error){
      capabilities.clear();
      retryAt=Date.now()+3000;
      console.warn("V13 queue retained",error);
    }finally{sending=false;}
  }

  window.v31ReliableSend=drain;
  window.v31ProcessQueue=drain;
  window.v31CheckRecordTransport=endpoint=>checkCapability(endpoint,true);
  setInterval(drain,250);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)drain();});
  window.addEventListener("focus",drain);
  window.addEventListener("online",()=>{retryAt=0;drain();});
  setTimeout(drain,100);
})();
