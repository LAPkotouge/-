// =====================================================
// V30：送信安定化＋アプリ内データ再送信
// =====================================================

// 危険操作ボタンの視認性を強化
(function setupDangerClearStyle(){
  const style=document.createElement('style');
  style.textContent=`
    .appClearBtn{
      border:2px solid #111 !important;
      color:#fff !important;
      font-weight:900 !important;
      letter-spacing:.03em;
      text-shadow:
        -1px -1px 0 #000,
         1px -1px 0 #000,
        -1px  1px 0 #000,
         1px  1px 0 #000,
         0    2px 2px rgba(0,0,0,.9) !important;
      background:repeating-linear-gradient(
        135deg,
        #f4d000 0,
        #f4d000 14px,
        #111 14px,
        #111 28px
      ) !important;
    }
    .sheetClearBtn{
      border:2px solid #a91515 !important;
      background:#d71920 !important;
      color:#fff !important;
      font-weight:900 !important;
      letter-spacing:.03em;
      text-shadow:0 1px 2px rgba(0,0,0,.45) !important;
    }
    .sheetClearBtn:disabled{opacity:.55}
  `;
  document.head.appendChild(style);
})();

// -----------------------------------------------------
// V30：アプリ内データを現在の地点シートへ再送信
// 誤って「シート全消去」した場合の復旧用
// =====================================================
(function setupV30Restore(){
  const clearActions=document.querySelector('.clearActions');
  if(!clearActions || document.getElementById('resendLocalRecordsV30')) return;

  const wrap=document.createElement('div');
  wrap.style.marginTop='8px';
  wrap.innerHTML=`
    <button type="button" id="resendLocalRecordsV30" class="testBtn" style="border-color:#176b36;color:#176b36;font-weight:900;">
      アプリ内データをシートへ再送信
    </button>
    <div id="resendLocalStatusV30" class="hint"></div>
    <p class="small" style="margin-top:5px;">
      誤って現在地点のシートを全消去した場合の復旧用です。Apps Script V30安定化版では同じ記録IDは二重登録しません。
    </p>`;
  clearActions.insertAdjacentElement('afterend',wrap);

  const btn=document.getElementById('resendLocalRecordsV30');
  const status=document.getElementById('resendLocalStatusV30');

  function currentFormValue(id,fallback=''){
    const el=document.getElementById(id);
    return String((el && el.value) || fallback || '').trim();
  }

  function matchingRecords(){
    const event=currentFormValue('sEvent',cfg.event);
    const date=currentFormValue('sDate',cfg.date);
    const point=currentFormValue('sPoint',cfg.point);

    return records
      .filter(r=>{
        if(r.cancelled || r.invalidGap) return false;
        if(String(r.event||'').trim()!==event) return false;
        if(String(r.date||'').trim()!==date) return false;
        if(String(r.point||'').trim()!==point) return false;
        return true;
      })
      .sort((a,b)=>(Number(a.seqNo)||0)-(Number(b.seqNo)||0) || (Number(a.ts)||0)-(Number(b.ts)||0));
  }

  async function resendLocalRecords(){
    const endpoint=currentFormValue('sEndpoint',cfg.endpoint);
    const sheetId=currentFormValue('sSheetId',cfg.sheetId);
    const point=currentFormValue('sPoint',cfg.point);
    const event=currentFormValue('sEvent',cfg.event);
    const date=currentFormValue('sDate',cfg.date);
    const items=matchingRecords();

    if(!endpoint){ alert('Google Apps Script URLを設定してください。'); return; }
    if(!sheetId){ alert('保存先スプレッドシートIDを設定してください。'); return; }
    if(!point || point==='地点未設定'){ alert('地点名を設定してください。'); return; }
    if(!navigator.onLine){ alert('オフラインのため再送信できません。'); return; }
    if(!items.length){
      status.textContent='再送信できるアプリ内データがありません。現在の大会・開催日・地点を確認してください。';
      return;
    }

    const ok1=confirm(
      `【復旧用 再送信】\n\n大会：${event}\n開催日：${date||'未設定'}\n地点：${point}\n対象：${items.length}件\n\nアプリ内データを現在の地点シートへ再送信します。\nApps Script V30安定化版では、同じ記録IDが既に存在する行は追加しません。\n\n実行しますか？`
    );
    if(!ok1) return;

    const ok2=confirm(
      `最終確認です。\n\nアプリ内の ${items.length}件 を「${point}」シートへ再送信します。\nよろしいですか？`
    );
    if(!ok2) return;

    const pendingIds=new Set(sendQueue.map(item=>String(item.id)));
    const toSend=items.filter(item=>item.id&&!pendingIds.has(String(item.id)));
    sendQueue.push(...toSend.map(item=>({...item,endpoint,sheetId,point,event,date,recovery:true})));
    save();
    render();
    status.textContent=toSend.length+"件を再送信キューに追加しました。未送信件数とシートの記録を確認してください。";
    processQueue();
  }

  btn.addEventListener('click',resendLocalRecords);
})();
