return function zhiyeResult(res) {
  const d = res.data;
  if (res.code !== 1) return [d.answer, undefined];
  const result = [d.question,d.answer,{ai:d.ai,tags:d.tags}];
  if (typeof document === 'undefined' ||
      !/(^|\.)zhihuishu\.com$/i.test(location.hostname)) return result;
  const log = (msg) => console.info('[知页 1.7] ' + msg);
  const isReview=()=>location.hostname==='studentexamcomh5.zhihuishu.com' &&
    /^\/studentReviewTestOrExam(?:\/|$)/.test(location.pathname);
  const inputs='.fillAnswer input.el-input__inner,.fillAnswer textarea.el-textarea__inner';
  const visible = el => el.isConnected && el.getClientRects().length &&
    !el.closest('[hidden],[inert],[aria-hidden=true]') && getComputedStyle(el).visibility !== 'hidden';
  // Element UI updates the text on input. The question component records it on keyup.
  // OCS may use its tab cache on later questions and skip this wrapper entirely.
  function reviewEvents() {
    const id=Symbol.for('zhiye.review.events.1.7');
    if (document[id]) return document[id];
    const pending=new WeakMap(), recorded=new WeakMap(), updated=new WeakMap();
    const group=el=>el.closest('.questionContent,.ques-detail');
    const label=root=>root.querySelector('.questionName')?.textContent;
    const editable=el=>isReview() && visible(el) && el.matches(inputs) &&
      !el.matches(':disabled,[readonly],[aria-disabled=true]') && !el.closest('[aria-readonly=true]');
    function notify(el) {
      if(!editable(el) || !el.value.trim()) return;
      const win=el.ownerDocument.defaultView;
      el.dispatchEvent(new win.KeyboardEvent('keyup',{
        key:'End',code:'End',bubbles:true,composed:true
      }));
    }
    function listen(e) {
      const el=e.target;
      if (!el?.matches?.(inputs)) return;
      clearTimeout(pending.get(el));
      const root=group(el);
      if (!root || !editable(el)) return;
      const title=label(root);
      if (!title) return;
      if(e.type==='input' && !e.isComposing) updated.set(el,{title,value:el.value});
      if (e.type==='keyup' && !e.isComposing) {
        recorded.set(el,{title,value:el.value});
        return;
      }
      recorded.delete(el);
      if(e.type!=='input' || e.isComposing || e.inputType!=='insertText' ||
         document.activeElement!==el || !el.value.trim()) return;
      const value=el.value,url=location.href;
      pending.set(el,setTimeout(()=>{
        if(location.href===url && group(el)===root && label(root)===title &&
           el.value===value && document.activeElement===el) notify(el);
      },160));
    }
    for(const event of ['input','keyup','keydown','compositionstart','beforeinput','paste','cut','drop'])
      document.addEventListener(event,listen,true);
    function matchesLast(map,el){
      const last=map.get(el),root=group(el);
      return !!last && !!root && last.value===el.value && last.title===label(root);
    }
    const api={notify,seen:el=>matchesLast(recorded,el),synced:el=>matchesLast(updated,el)};
    Object.defineProperty(document,id,{value:api});
    return api;
  }
  const review=isReview()?reviewEvents():null;
  if (d.type !== 'completion') return result;
  const norm = s => String(s || '').normalize('NFC')
    .replace(/[\s\u00ad\u200b-\u200f\u2060\ufeff]/g,'')
    .replace(/（/g,'(').replace(/）/g,')').replace(/，/g,',')
    .replace(/^(\d{1,3}[、.](?!\d))?(?:【填空题】|\[填空题\]|\(填空题\))?/,'')
    .replace(/_{2,}|\(_*\)/g,'□');
  const field = 'textarea,input:not([type]),input[type="text"],input[type="number"],[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]';
  const rules = [
    ['.exam-item','.quest-title .option-name,.quest-title'],
    ['.q_main','.question-topic'],
    ['.examPaper_subject','.subject_describe > div,.smallStem_describe > div:nth-child(2),.subject_describe'],
    ['.questionContent','.questionName .centent-pre,.questionName .content-pre'],
    ['.question-area-content','.text-mainText.font-medium'],
    ['.question-item','.qeustion-content,.question-content,.combination-content'],
    ['.questionBox','.questionContent']
  ];
  const matches = el => {
    const target = norm(d.question);
    if (!target) return false;
    if (norm(el.innerText) === target) return true;
    const clone = el.cloneNode(true);
    for (const node of clone.querySelectorAll(field)) node.replaceWith('____');
    return norm(clone.textContent) === target;
  };
  let pinned;
  function locate() {
    const found = new Set();
    for (const [root,title] of rules) {
      for (const block of document.querySelectorAll(root)) {
        if (!visible(block)) continue;
        if ([...block.querySelectorAll(title)].some(t => visible(t) && matches(t))) found.add(block);
      }
    }
    const inner = [...found].filter(el => ![...found].some(other=>el!==other && el.contains(other)));
    if (inner.length!==1 || (pinned && pinned!==inner[0])) return null;
    const root = inner[0];
    pinned=root;
    const controls = [...root.querySelectorAll(field)].filter(el => visible(el) &&
      !el.closest('[role="search"],[role="combobox"],.el-select,.comment-box,.search-box,[aria-readonly=true]') &&
      !el.matches(':disabled,[readonly],[aria-disabled=true]'));
    const marked = controls.filter(el=>el.closest('.fillAnswer,.fill-answer,.subject_node,.vditor-content,.real-editor,.blank-input,.fill-blank,.quest-answer'));
    return marked.length ? marked : controls;
  }
  function read(el) {
    return ('value' in el ? el.value : el.textContent).replace(/[\u200b\ufeff]/g,'').trim();
  }
  function put(el,value) {
    const win=el.ownerDocument.defaultView;
    if (el.matches('input,textarea')) {
      const proto=el.tagName==='TEXTAREA'?win.HTMLTextAreaElement.prototype:win.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);
    } else {
      const editor=el.closest('.real-editor')?.ckeditorInstance;
      if (typeof editor?.data?.set==='function') {
        const p=document.createElement('p');
        p.textContent=value;
        editor.data.set(p.outerHTML);
      } else {
        el.textContent=value;
      }
    }
    el.dispatchEvent(new win.InputEvent('input',{bubbles:true,composed:true,inputType:'insertText',data:value}));
    el.dispatchEvent(new win.Event('change',{bubbles:true,composed:true}));
  }
  const startURL=location.href;
  const lock=Symbol.for('zhiye.fill.1.7');
  // The wrapper and the OCS desktop keyboard can finish in either order.
  // Only collapse two exact copies of THIS blank's answer during this run.
  function doubled(value,answer) {
    return value===answer+answer || (value.startsWith(answer) && value.slice(answer.length).trim()===answer);
  }
  function watch(root,boxes,parts,find) {
    const signature=JSON.stringify([startURL,norm(d.question),parts]);
    const previous=root[lock];
    if(previous?.signature===signature && previous.boxes.every((el,i)=>el===boxes[i]))return false;
    previous?.close();
    const life={signature,boxes,close};
    root[lock]=life;
    const started=performance.now();
    const events=['input','compositionstart','beforeinput','keydown','paste','cut','drop'];
    let timer,writing=false;
    function close() {
      clearInterval(timer);
      for(const e of events)root.removeEventListener(e,onEdit,true);
      if(root[lock]===life)delete root[lock];
    }
    function check() {
      if(writing || root[lock]!==life)return;
      try {
        if(location.href!==startURL || !root.isConnected || performance.now()-started>4800)return close();
        const current=find();
        if(!current || current.length!==boxes.length || boxes.some((el,i)=>el!==current[i]))return close();
        for(const [i,el] of boxes.entries()){
          if(!visible(el) || el.matches(':disabled,[readonly],[aria-disabled=true]') ||
              el.closest('[aria-readonly=true]'))return close();
          if(!doubled(read(el),parts[i]))continue;
          writing=true;
          try {
            put(el,parts[i]);
            if(review && read(el)===parts[i] && find()?.[i]===el)review.notify(el);
          } finally {writing=false;}
        }
      } catch {close();}
    }
    function onEdit(e) {
      if(writing || !boxes.includes(e.target))return;
      if(e.isComposing || ['compositionstart','paste','cut','drop'].includes(e.type) ||
          ['Backspace','Delete'].includes(e.key) || /delete|paste|drop|history/i.test(e.inputType||''))return close();
      if(e.type==='input')queueMicrotask(check);
    }
    for(const e of events)root.addEventListener(e,onEdit,true);
    timer=setInterval(check,120);
    return true;
  }
  function attempt(remaining) {
    try {
      if (location.href!==startURL) return;
      const boxes=locate();
      if (!boxes) {
        if (!pinned) log('未找到唯一题目，已跳过。');
        return;
      }
      const values=String(d.answer).split('#').map(s=>s.trim());
      if (!boxes.length || boxes.length!==values.length || values.some(s=>!s)) {
        if (remaining) setTimeout(()=>attempt(remaining-1),120);
        else log('未找到唯一题目或空数不一致，已跳过。');
        return;
      }
      if (boxes.some((el,i)=>(read(el) && read(el)!==values[i]) ||
          (el.maxLength>=0 && values[i].length>el.maxLength) ||
          (el.type==='number' && !/^-?\d+(?:\.\d+)?$/.test(values[i])))) {
        log('框内已有不同内容或输入类型不兼容，已跳过。');
        return;
      }
      if(!watch(pinned,boxes,values,locate))return;
      for (let i=0;i<boxes.length;i++) {
        const el=boxes[i];
        if (!visible(el) || (read(el) && read(el)!==values[i])) continue;
        if (!read(el)) put(el,values[i]);
      }
      setTimeout(()=>{
        try {
          if (location.href!==startURL) return;
          const current=locate();
          if (!current) return;
          if (current.length===values.length && current.every((el,i)=>read(el)===values[i])) {
            log('已核对 '+values.length+' 个文本框。');
          } else if (remaining && boxes.some(el=>!el.isConnected)) {
            attempt(remaining-1);
          } else log('网页未保留输入，请手动核对。');
        } catch {log('无法核对写入结果。')}
      },150);
    } catch {log('当前页面无法补写，请手动核对。')}
  }
  function studentReview() {
    const parts=String(d.answer).split('#').map(v=>v.trim());
    if (!parts.length || parts.some(v=>!v)) return;
    const titles='.questionName .centent-pre,.questionName .content-pre,.questionName p';
    const locateReview=()=>{
      if (location.href!==startURL) return null;
      const blocks=new Set();
      for (const node of document.querySelectorAll(titles)) {
        if (!visible(node) || !matches(node)) continue;
        const group=node.closest('.questionName');
        const scope=group.closest('.questionContent,.ques-detail');
        if (!scope || !visible(scope)) continue;
        const groups=[...scope.querySelectorAll('.questionName')].filter(visible);
        if (groups.length!==1 || groups[0]!==group) continue;
        const label=[...group.querySelectorAll('.questionTitle,.letterSortNum')].map(n=>n.textContent).join('');
        if (/单选|多选|判断|简答/.test(label) && !label.includes('填空')) continue;
        blocks.add(scope);
      }
      if (blocks.size!==1) return null;
      const root=[...blocks][0];
      const boxes=[...root.querySelectorAll(inputs)].filter(visible);
      return {root,boxes};
    };
    const first=locateReview();
    if (!first) {log('未定位到唯一的智慧树填空题。');return;}
    const root=first.root;
    const currentBoxes=()=>{
      const here=locateReview();
      return here?.root===root?here.boxes:null;
    };
    function arm(boxes) {
      if(boxes.some((el,i)=>read(el) && read(el)!==parts[i]))return false;
      return watch(root,boxes,parts,currentBoxes);
    }
    let armed=null;
    if(first.boxes.length===parts.length){
      if(!arm(first.boxes))return;
      armed=first.boxes;
      if(armed.every(el=>read(el)))return;
    } else if(first.boxes.some(el=>read(el)))return;
    const start=performance.now();
    let stopped=false, lastInput=start, writes=0, timer;
    const events=['beforeinput','input','compositionstart','keydown','paste','cut','drop'];
    const stop=()=>{
      stopped=true;
      clearTimeout(timer);
      for (const e of events) root.removeEventListener(e,observe,true);
    };
    function observe(e) {
      if (!e.target?.matches?.(inputs)) return;
      if (e.type==='compositionstart' || e.type==='paste' || e.type==='cut' || e.type==='drop' ||
          (e.type==='keydown' && ['Backspace','Delete'].includes(e.key)) ||
          (e.inputType||'').startsWith('delete')) {stop();return;}
      lastInput=performance.now();
    }
    for (const e of events) root.addEventListener(e,observe,true);
    const check=()=>{
      try {
        const now=performance.now();
        const current=locateReview();
        if (stopped || !current || current.root!==root || now-start>2200) return stop();
        const {boxes}=current;
        if(boxes.length===parts.length && (!armed || boxes.some((el,i)=>el!==armed[i]))){
          if(!arm(boxes))return stop();
          armed=boxes;
        }
        if (boxes.length===parts.length && now-lastInput>=320) {
          if (boxes.some((el,i)=>el.matches(':disabled,[readonly],[aria-disabled=true]') ||
              el.closest('[aria-readonly=true]') || !el.matches('textarea,input[type=text],input:not([type])') ||
              (el.maxLength>=0 && parts[i].length>el.maxLength))) return stop();
          const values=boxes.map(read);
          if (values.some((v,i)=>v && v!==parts[i])) return stop();
          if (writes<2 && boxes.some((el,i)=>!values[i] || !review.seen(el))) {
            writes++;
            for(let i=0;i<boxes.length;i++){
              const el=boxes[i];
              const live=locateReview();
              if (stopped || !live || live.root!==root || live.boxes.length!==parts.length ||
                  live.boxes[i]!==el || !visible(el)) return stop();
              if (read(el) && read(el)!==parts[i]) return stop();
              if (read(el) && review.seen(el)) continue;
              // OCS can also assign .value silently without notifying Vue.
              if (!read(el)) put(el,parts[i]);
              else if (!review.synced(el)) {
                const win=el.ownerDocument.defaultView;
                el.dispatchEvent(new win.InputEvent('input',{bubbles:true,composed:true,inputType:'insertText',data:parts[i]}));
              }
              if (!stopped && location.href===startURL && read(el)===parts[i] &&
                  locateReview()?.boxes[i]===el) review.notify(el);
            }
          }
          if (boxes.every((el,i)=>read(el)===parts[i]) && now-start>=1650) {
            log('智慧树填空内容已核对。');return stop();
          }
        }
        timer=setTimeout(check,100);
      } catch {stop();log('无法核对智慧树输入框。');}
    };
    // The desktop resolver clears the input before typing. Wait for it to settle.
    timer=setTimeout(check,560);
  }
  if (review) {
    try {studentReview();} catch {log('无法识别智慧树填空区。');}
  } else attempt(4);
  return result;
};
