'use strict';
const $=id=>document.getElementById(id);
const paths={
 home:'M3 10 12 3l9 7v11h-6v-7H9v7H3Z',
 book:'M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15',
 history:'M3 10a9 9 0 1 1 1 7M3 4v6h6m3-3v6l4 2',
 sliders:'M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7Zm6 10h4v6h-4Z',
 plug:'m14 8 5-5m-1 9 4-4M8 8l8 8m-7-7-3 3a4 4 0 0 0 6 6l3-3m-9 3-4 4',
 refresh:'M20 11a8 8 0 1 0-2 7m2-13v6h-6',
 cpu:'M5 5h14v14H5ZM9 9h6v6H9ZM9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
 spark:'M10 4q0 8 8 8-8 0-8 9 0-9-8-9 8 0 8-8ZM19 2v6m-3-3h6',
 image:'M3 4h18v16H3ZM3 17l5-5 4 4 4-5 5 6M8 8h1',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
 up:'M12 16V3m-5 5 5-5 5 5M3 15v6h18v-6',
 down:'M12 3v13m-5-5 5 5 5-5M3 15v6h18v-6',
 plus:'M12 4v16M4 12h16', check:'m4 12 5 5L20 6',
 info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 16v-5m0-4v.5',
 copy:'M9 9h12v12H9ZM5 15H3V3h12v2',
 chart:'M4 20v-6m8 6V4m8 16V9',
 target:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-5 0a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z'
};
const icon=k=>'<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[k]+'"/></svg>';
document.querySelectorAll('[data-i]').forEach(n=>n.insertAdjacentHTML('afterbegin',icon(n.dataset.i)));
const types={single:'单选题',multiple:'多选题',judgement:'判断题',completion:'填空题',other:'其他'};
const sources={ai:'AI 生成',cache:'命中题库',error:'未解答'};
const titles={home:'工作台',bank:'我的题库',logs:'查询记录',settings:'模型设置',ocs:'OCS 接入'};
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const opts=obj=>Object.entries(obj).map(([k,v])=>'<option value="'+esc(k)+'">'+esc(v)+'</option>').join('');
const badge=(txt,cls='')=>'<span class="pill '+cls+'">'+esc(txt)+'</span>';
const empty=(name,txt,sub)=>'<div class="empty">'+icon(name)+'<b>'+txt+'</b>'+sub+'</div>';
let state,view,kind='single',page=1,timer,editId,delay,seq=0,dirty=false,loaded=false;
function toast(msg){
  const t=$('toast'); t.textContent=msg;t.hidden=false;
  (document.querySelector('dialog[open]')||document.body).append(t);
  clearTimeout(timer);timer=setTimeout(()=>t.hidden=true,3600);
}
async function api(route,data={}){
  let r;
  try{ r=await fetch('/api/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Session':document.querySelector('[name=session]').content},body:JSON.stringify(data)}) }
  catch{throw Error('无法连接本机服务，请检查启动窗口。')}
  const out=await r.json();
  if(!r.ok)throw Error(out.error||'请求失败');
  return out;
}
window.addEventListener('unhandledrejection',e=>{toast(e.reason.message||'操作失败');e.preventDefault()});
async function busy(btn,text,fn){
  const old=btn.innerHTML;btn.disabled=true;btn.textContent=text;
  try{await fn()}finally{btn.disabled=false;btn.innerHTML=old}
}
function download(name,data){
  const a=document.createElement('a');a.download=name;
  a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}
function draw(){
  const s=state,t=s.today;
  $('guard').hidden=!(s.guard?.paused||s.guard?.recovering);
  if(!$('guard').hidden){
    $('guardMessage').textContent=s.guard.paused
      ? '模型接口连续失败，OCS 暂停调用。约 '+s.guard.retry_after+' 秒后自动恢复，缓存仍可用。'
      : '已结束暂停。下一次需要模型的查询会自动检查连接。';
  }
  $('date').textContent=new Date().toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long',year:'numeric'});
  $('host').textContent=location.host;
  $('modelTag').querySelector('span').textContent=s.config.model||'未配置模型';
  $('welcome').hidden=!!s.config.model;
  $('lastOcs').textContent=s.connected?'最近收到 OCS 请求　'+s.connected:'尚未收到 OCS 请求';
  const data=[['收录题目',s.count,'已核验 '+s.verified+' 题','book'],['今日查询',t.total,'AI 解答 '+t.generated+' 次','chart'],
    ['今日命中率',t.total?Math.round(100*t.hits/t.total)+'%':'—','命中题库 '+t.hits+' 次','target'],['今日 Tokens',t.tokens,'按接口返回量统计','cpu']];
  $('stats').innerHTML=data.map(([label,num,desc,i])=>'<div class="metric"><div>'+label+icon(i)+'</div><strong>'+num.toLocaleString()+'</strong><small>'+desc+'</small></div>').join('');
  $('recent').innerHTML=s.recent.map(r=>'<button class="recent" data-log="'+r.id+'"><span class="cut">'+esc(r.title)+'</span><span class="meta">'+badge(sources[r.source],r.source)+r.created.slice(5,16)+'<span class="right">'+r.ms+' ms</span></span></button>').join('')||empty('history','还没有查询记录','工作台和 OCS 的查询会显示在这里');
}
async function update(){
  try{
    state=await api('state');draw();
    $('online').className='';$('online').innerHTML='<i></i>本地服务运行中';
  }catch(e){
    $('online').className='bad';$('online').innerHTML='<i></i>服务已断开';throw e
  }
}
async function route(){
  const hash=location.hash.slice(1);
  view=Object.hasOwn(titles,hash)?hash:'home';
  const target=view;
  $('pageTitle').textContent=titles[view];
  document.title=titles[view]+' · 知页 AI 题库';
  document.querySelectorAll('nav a').forEach(a=>a.classList.toggle('active',a.hash==='#'+view));
  const list=view==='bank'||view==='logs';
  document.querySelectorAll('main>section').forEach(n=>n.hidden=n.id!==(list?'library':view));
  window.scrollTo(0,0);
  await update();
  if(target!==view)return;
  if(view==='settings'&&!dirty)fillConfig();
  if(view==='ocs')showOcs(await api('ocs'));
  if(list && (view==='bank'||view==='logs')){
    $('term').value='';$('kind').value='';page=1;
    $('bankTools').hidden=view!=='bank';$('clean').hidden=view!=='logs';
    $('filter').innerHTML='<option value="">全部状态</option>'+opts(view==='bank'?{'1':'已核验','0':'待核验'}:sources);
    await listRows();
  }
}
$('reload').onclick=()=>busy($('reload'),'…',async()=>{await update();if(view==='logs'||view==='bank')await listRows();if(view==='ocs')showOcs(await api('ocs'));toast('数据已更新')});
$('stop').onclick=async()=>{
  if(!confirm('确认停止本机题库？正在处理的请求可能中断。双击启动脚本可重新打开。'))return;
  await api('stop');$('stop').disabled=true;$('online').innerHTML='<i></i>已停止服务';$('online').className='bad';toast('已停止，请双击启动脚本重新打开')
};
$('resume').onclick=async()=>{
  await api('resume');await update();toast('OCS 已恢复调用模型')
};
$('types').innerHTML=Object.entries(types).map(([k,v])=>'<button data-kind="'+k+'" type="button">'+v+'</button>').join('');
function selectKind(k){
  kind=k;
  $('result').hidden=true;
  $('types').querySelectorAll('button').forEach(b=>b.classList.toggle('chosen',b.dataset.kind===k));
  $('optionLabel').hidden=!['single','multiple','other'].includes(k);
}
selectKind(kind);
$('ask').oninput=()=>{$('result').hidden=true};
$('types').onclick=e=>{if(e.target.dataset.kind)selectKind(e.target.dataset.kind)};
$('pictures').onchange=()=>{
  const list=[...$('pictures').files];
  if(list.length>4||list.reduce((s,f)=>s+f.size,0)>8*1024*1024){
    toast('最多 4 张图片，合计不超过 8 MB');clearPics();return
  }
  $('unpic').hidden=!list.length;$('picLabel').textContent=list.length?list.length+' 张图片':'附加图片';
};
function clearPics(){$('pictures').value='';$('pictures').onchange()}
$('unpic').onclick=clearPics;
function fillQuestion(q){
  selectKind(q.type);$('qtitle').value=q.title;$('qoptions').value=q.options;
  clearPics();$('result').hidden=true;$('fresh').checked=false;
}
$('sample').onclick=()=>fillQuestion({type:'single',title:'太阳系中体积最大的行星是哪一颗？',options:'A. 地球\nB. 木星\nC. 火星\nD. 金星'});
$('ask').onsubmit=async e=>{
  e.preventDefault();
  await busy(e.submitter||$('ask').querySelector('.primary'),'查询中…',async()=>{
    const result=$('result');result.hidden=true;
    const images=await Promise.all([...$('pictures').files].map(f=>new Promise((resolve,reject)=>{
      const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('无法读取图片'));reader.readAsDataURL(f)
    })));
    const payload={title:$('qtitle').value,options:$('optionLabel').hidden?'':$('qoptions').value,type:kind,images,refresh:$('fresh').checked};
    let response;
    const controls=[...$('ask').elements].filter(el=>!el.disabled);
    controls.forEach(el=>el.disabled=true);
    try{response=await api('ask',payload)}
    finally{controls.forEach(el=>el.disabled=false)}
    const {code,data:r}=response;
    result.className=code?'':'bad';
    result.innerHTML=badge(code?r.tags[0]:'未解答',r.source)+'　'+r.ms+' ms<strong>'+esc(r.answer)+'</strong>'+
      (r.fallback_reason?'<p>已切换至备用模型 '+esc(r.model)+' · '+esc(r.fallback_reason)+'</p>':'')+
      (code?'<p>'+esc(r.model||'人工录入')+' · '+(r.saved?'已收录':'未写入题库')+(r.ai?' · 请核验答案':'')+'</p>':'');
    result.hidden=false;result.scrollIntoView({block:'nearest',behavior:'smooth'});await update()
  })
};
$('etype').innerHTML=opts(types);$('kind').innerHTML='<option value="">全部题型</option>'+opts(types);
function fillConfig(){
  const c=state.config;
  for(const k of ['url','model','fallback','timeout'])$(k).value=c[k]??'';
  for(const k of ['cache','vision'])$(k).checked=c[k];
  $('clear').checked=false;$('key').value='';$('removeKey').hidden=!c.hasKey;
  $('keyHint').textContent=c.hasKey?'已加密保存，留空沿用':'未保存';
  loaded=true;
}
$('config').oninput=e=>{
  dirty=true;$('notice').textContent='';
  if(e.target.id==='url'||e.target.id==='key'){
    $('models').innerHTML='';$('modelList').hidden=true
  }
  if(e.target.id==='clear'&&e.target.checked)$('key').value='';
  if(e.target.id==='key'&&e.target.value)$('clear').checked=false
};
function configAction(btn,action){
  if(!loaded)return;
  const data={url:$('url').value.trim(),model:$('model').value.trim(),key:$('key').value.trim(),timeout:Number($('timeout').value),cache:$('cache').checked,vision:$('vision').checked,clear:$('clear').checked};
  data.fallback=$('fallback').value.trim();
  if(action==='testFallback'){
    if(!data.fallback || data.model.toLowerCase()===data.fallback.toLowerCase())return toast('请填写不同的备用模型');
    data.model=data.fallback;data.fallback='';action='test';
  }
  const n=$('notice');n.textContent='';n.className='';
  return busy(btn,'处理中…',async()=>{
    const controls=[...$('config').elements].filter(el=>el!==btn);
    controls.forEach(el=>el.disabled=true);
    try{
      const out=await api(action,data);
      if(action==='test')n.textContent='连接成功 · '+out.ms+' ms'+(dirty?'，请保存设置后使用。':'');
      if(action==='save'){
        dirty=false;await update();fillConfig();n.textContent='设置已保存，可前往工作台搜题。';
      }
      if(action==='models'){
        const obj=Object.fromEntries(out.models.map(m=>[m,m]));
        $('models').innerHTML=opts(obj);$('selectModel').innerHTML='<option value="">选择可用模型</option>'+opts(obj);
        $('modelList').hidden=!out.models.length;n.textContent='获取到 '+out.models.length+' 个模型，也可直接输入名称。';
      }
    }catch(e){n.className='bad';n.textContent=e.message}
    finally{controls.forEach(el=>el.disabled=false)}
  })
}
$('selectModel').onchange=()=>{if($('selectModel').value){$('model').value=$('selectModel').value;dirty=true}};
$('getModels').onclick=e=>configAction(e.currentTarget,'models');
$('test').onclick=e=>configAction(e.currentTarget,'test');
$('testFallback').onclick=e=>configAction(e.currentTarget,'testFallback');
$('config').onsubmit=e=>{e.preventDefault();configAction(e.submitter||$('config').querySelector('.primary'),'save')};
function showOcs(w){w[0].data.token='••••••••••••••••';$('preview').textContent=JSON.stringify(w,null,2)}
$('copy').onclick=async()=>{
  const text=JSON.stringify(await api('ocs'));
  try{await navigator.clipboard.writeText(text);toast('完整配置已复制，请粘贴到 OCS')}
  catch{download('知页-OCS.json',JSON.parse(text));toast('无法写入剪贴板，已下载配置文件')}
};
$('download').onclick=async()=>download('知页-OCS.json',await api('ocs'));
$('rotate').onclick=async()=>{
  if(confirm('重置后旧配置立即失效，需要重新复制到 OCS。继续吗？')){
    showOcs(await api('rotate'));toast('已重置，请重新复制配置')
  }
};

let rows=[];
async function listRows(){
  const current=++seq,bank=view==='bank';
  const data=await api(view,{page,term:$('term').value,type:$('kind').value,filter:$('filter').value});
  if(current!==seq)return;
  rows=data.items;page=data.page;
  const tr=rows.map((r,i)=>{
    const tag=bank?(r.verified?badge('已核验'):badge('待核验','ai')):badge(sources[r.source],r.source);
    const info=bank?r.updated:r.created;
    return '<tr><td><span class="cut">'+esc(r.title)+'</span></td><td>'+types[r.type]+'</td><td><span class="cut">'+esc(r.answer)+'</span></td><td>'+tag+'</td><td class="meta">'+esc(info.slice(5))+(bank?'':' · '+esc(r.origin))+'</td><td><button class="link" data-index="'+i+'">'+(bank?'编辑':'详情')+'</button></td></tr>';
  }).join('');
  $('table').innerHTML=tr?'<table><thead><tr><th>题目</th><th>题型</th><th>答案 / 提示</th><th>状态</th><th>'+(bank?'更新时间':'时间 / 来源')+'</th><th>操作</th></tr></thead><tbody>'+tr+'</tbody></table>':empty(bank?'book':'history','没有符合条件的记录',bank?'试试更改筛选条件，或新增一道题目':'查询后在此查看详情');
  const max=Math.max(1,Math.ceil(data.count/12));
  $('pages').innerHTML='共 '+data.count+' 条<span class="right">'+page+' / '+max+'</span><button id="prev">上一页</button><button id="next">下一页</button>';
  $('prev').disabled=page<=1;$('next').disabled=page>=max;
  $('prev').onclick=()=>{page--;return listRows()};$('next').onclick=()=>{page++;return listRows()};
}
for(const id of ['term','kind','filter'])$(id).oninput=()=>{
  clearTimeout(delay);delay=setTimeout(()=>{if(['bank','logs'].includes(view)){page=1;listRows()}},180)
};
function edit(row={}){
  editId=row.id;$('editTitle').textContent=row.id?'编辑题目':'新增题目';
  $('delete').hidden=!row.id;
  for(const k of ['title','options','answer','type'])$('e'+k).value=row[k]||(k==='type'?'single':'');
  $('editor').showModal();
}
function detail(r){
  if(!r){toast('记录已清除');return}
  const opts=r.parsed_choices?.map(([k,v])=>k+'. '+v).join('\n')||r.options;
  const labels=r.choice_labels?'<h3>选项编号</h3>'+esc([...r.choice_labels].join('、')):'';
  $('detailContent').innerHTML=badge(sources[r.source],r.source)+'　'+esc(r.origin)+' · '+esc(r.created)+'<h3>'+types[r.type]+'</h3>'+esc(r.title)+'<pre>'+esc(opts)+'</pre>'+labels+'<h3>结果</h3>'+esc(r.answer)+'<h3>调用信息</h3><p>'+esc(r.model||'本地')+' · '+r.ms+' ms · '+r.tokens+' tokens</p>';
  if(r.fallback_reason) $('detailContent').insertAdjacentHTML('beforeend','<h3>备用模型切换原因</h3><p>'+esc(r.fallback_reason)+'</p>');
  else if(r.retries) $('detailContent').insertAdjacentHTML('beforeend','<p>超时后已自动重试 '+Number(r.retries)+' 次</p>');
  if(r.raw_answer){
    $('detailContent').insertAdjacentHTML('beforeend','<h3>模型原始回答</h3><pre>'+esc(r.raw_answer)+'</pre>');
  }
  $('retry').onclick=()=>{$('detail').close();fillQuestion(r);location.hash='home'};
  $('detail').showModal()
}
$('recent').onclick=async e=>{
  const b=e.target.closest('[data-log]');if(b)detail((await api('logs',{id:b.dataset.log})).items[0])
};
$('table').onclick=e=>{
  const i=e.target.dataset.index;if(i!=null)(view==='bank'?edit:detail)(rows[i])
};
document.querySelectorAll('.close').forEach(b=>b.onclick=()=>b.closest('dialog').close());
$('create').onclick=()=>edit();
$('editForm').onsubmit=async e=>{
  e.preventDefault();
  await api('item',{id:editId,title:$('etitle').value,type:$('etype').value,options:$('eoptions').value,answer:$('eanswer').value});
  $('editor').close();toast('已保存并核验');page=1;await listRows()
};
$('delete').onclick=async()=>{
  if(!confirm('确认删除这道题？'))return;
  await api('delete',{id:editId});$('editor').close();toast('题目已删除');await listRows()
};
$('clean').onclick=async()=>{
  if(!confirm('确认清空全部查询记录和相关统计？已收录的题目会保留。'))return;
  await api('clear');await listRows();await update()
};
$('exportBtn').onclick=async()=>download('知页题库.json',await api('export'));
$('importBtn').onclick=()=>$('infile').click();
$('infile').onchange=async e=>{
  const f=e.target.files[0];if(!f)return;e.target.value='';
  if(f.size>12*1024*1024)return toast('请选择 12 MB 以内的 JSON 文件');
  let items;try{items=JSON.parse(await f.text())}catch{return toast('无效的 JSON 文件')}
  const out=await api('import',{items});
  toast('新增 '+out.added+' 题，跳过重复 '+out.skipped+' 题');page=1;await listRows()
};
window.addEventListener('hashchange',route);
setInterval(async()=>{
  if(document.hidden)return;
  try{
    const before=state?.recent[0]?.id;
    await update();
    if(view==='logs'&&page===1&&before!==state.recent[0]?.id)await listRows();
  }catch{}
},8000);
route();
