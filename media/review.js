'use strict';
(() => {
  const $=id=>document.getElementById(id);
  const main=document.querySelector('main');
  const vscode=typeof acquireVsCodeApi==='function'?acquireVsCodeApi():null;
  const key=location.hash.slice(1).split('~')[0];
  const make=(tag,cls,text)=>{
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!==undefined)el.textContent=text;
    return el;
  };
  const btn=(label,cls,fn)=>{
    const el=make('button',cls,label);
    el.onclick=e=>{e.stopPropagation();fn()};return el;
  };
  const picker=$('picker');
  const map=attachOverview($('map'),$('scroller'),$('editor'),index=>{
    if(!Number.isInteger(index)||!units[index])return;
    active=pendingByIndex.get(index)?.[0]??index;refresh();scrollToActive();
  });
  let visible=[],pickIndex=0;
  function results(){
    const query=$('search').value.trim().toLowerCase();
    visible=data.files.map((f,i)=>({f,i})).filter(({f})=>f.path.toLowerCase().includes(query));
    if(pickIndex>=visible.length)pickIndex=0;
    const list=$('results');list.replaceChildren();
    visible.forEach(({f,i},n)=>{
      const b=btn('',n===pickIndex?'active':'',()=>{picker.close();open(i)});
      const name=f.path.split('/').pop();
      b.title=f.path;b.append(make('b','',name),make('small','',f.path.slice(0,-name.length)||'./'),
        make('span','',selected[f.id].filter(x=>!x).length+' 待选'));
      list.append(b);
    });
    list.children[pickIndex]?.scrollIntoView({block:'nearest'});
    $('fileHelp').textContent=visible.length?'选择文件后会定位到第一处建议。':'当前草稿没有匹配的文件。';
    if(!vscode&&data.mode==='proposal'){
      $('fileHelp').textContent+=' 要找项目原文件，请在 Codex 项目对话中按 ⌘P。';
    }
  }
  function browse(){
    if(!data)return;
    $('search').value='';pickIndex=fileIndex;
    if(!picker.open)picker.showModal();
    results();$('search').focus();
  }
  $('closeFiles').onclick=()=>picker.close();
  // A click on the transparent backdrop dismisses only the picker.
  picker.addEventListener('click',e=>{
    if(e.target!==picker)return;
    const box=picker.getBoundingClientRect();
    if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)picker.close();
  });
  $('browse').onclick=$('path').onclick=browse;
  $('search').oninput=()=>{pickIndex=0;results()};
  $('search').onkeydown=e=>{
    if(e.key==='Enter'&&visible[pickIndex]){e.preventDefault();picker.close();open(visible[pickIndex].i)}
    if(['ArrowUp','ArrowDown'].includes(e.key)&&visible.length){
      e.preventDefault();pickIndex=(pickIndex+(e.key==='ArrowUp'?-1:1)+visible.length)%visible.length;results();
    }
  };
  $('disk').onclick=()=> $('local').click();
  $('local').onchange=async e=>{
    const doc=e.target.files?.[0];e.target.value='';
    if(!doc)return;
    const help=$('fileHelp');
    if(doc.size>1048576){help.textContent='此文件超过草稿上限 1 MiB。';return}
    try{
      const text=await doc.text();
      const matches=data.files.map((f,i)=>({f,i})).filter(({f})=>{
        if(f.path.split('/').pop()!==doc.name)return false;
        const content=f.rows.map(r=>r.same??(data.mode==='live'?r.next:r.old)??'').join('');
        return content.replace(/^\uFEFF/,'')===text;
      });
      if(matches.length===1){picker.close();open(matches[0].i);return}
      if(matches.length>1){
        $('search').value=doc.name;pickIndex=0;results();
        help.textContent='有多份同名文件，请按目录选择。';return;
      }
      help.textContent='该文件不在当前草稿中，或原文已有变化。请选择对应的草稿文件。';
    }catch{help.textContent='无法读取所选的本地文件。'}
  };
  function openLinked(){
    if(!data||vscode||!key)return;
    const i=Number(location.hash.slice(1).split('~')[1]||0);
    if(Number.isInteger(i)&&data.files[i])open(i);
  }
  addEventListener('hashchange',openLinked);
  let data, selected, fileIndex=0, active=0, locked=false, finished=false,shared=false,revision=0,syncing=false,polling=false,timer,failures=0;
  const file=()=>data.files[fileIndex], picks=()=>selected[file().id];
  const hint=(msg,state='')=>{$('hint').hidden=false;$('hint').textContent=msg;$('hint').className=state};
  const fail=err=>{locked=false;hint(String(err.message||err),'error');if(data)refresh()};
  const send=async(kind,body={})=>{
    if(vscode){vscode.postMessage({kind,...body});return}
    const res=await fetch('/'+kind,{method:'POST',headers:{'Content-Type':'application/json','X-Review-Key':key},body:JSON.stringify(body)});
    if(!res.ok)throw Error((await res.text())||'连接已关闭，请重新生成审阅页');
    const msg=await res.json();
    if(kind==='state'&&(syncing||locked))return;
    receive(msg);
  };
  let testing=false;
  function receive(msg){
    if(msg.kind==='error'){syncing=false;fail(msg.message);return}
    if(msg.kind==='shortcut'&&msg.value==='file'){if(!picker.open&&!locked&&!syncing)$('keepFile').click();return}
    if(msg.kind==='shortcut'){if(!picker.open&&!locked&&!syncing){decide(msg.value)}return}
    if(msg.kind==='focus'){if(data&&data.files[msg.index])open(msg.index,msg.row||0);return}
    if(msg.kind==='closed'){
      locked=finished=true;clearInterval(timer);
      $('mode').textContent='会话已关闭';$('apply').textContent='已关闭';hint(msg.message,'error');if(data)refresh();return
    }
    if(msg.kind==='state'){
      if(vscode)syncing=false;
      if(msg.revision===revision&&msg.conflict&&locked)locked=false;
      if(finished||msg.revision<revision)return;
      link(msg);
      if(msg.conflict||msg.revision>revision){
        selected=msg.choices;revision=msg.revision;locked=false;
        if(msg.conflict)hint('另一端已修改选择，已同步最新结果。请核对后再操作。','error');
        refresh();
      }
      return;
    }
    if(msg.kind==='done'){
      if(msg.choices)selected=msg.choices;
      clearInterval(timer);$('linked').textContent='';
      locked=finished=true;syncing=false;hint(msg.message,'done');
      $('mode').textContent=data.mode==='demo'?'演示 · 未写入':data.mode==='live'?'本次选择已处理':
        msg.written?'已应用 · '+msg.written+' 个文件':'已结束 · 未写入';
      $('apply').textContent='已完成';refresh();
      document.querySelectorAll('#apply,#reset,#rejectFile,#keepFile,.unit button').forEach(b=>b.disabled=true);
      return;
    }
    if(msg.kind!=='init')return;
    data=msg.data;testing=!!msg.testing&&!!vscode;
    main.classList.toggle('single',data.files.length===1);
    document.body.classList.toggle('in-editor',!!vscode);
    $('browse').disabled=false;
    $('disk').hidden=!!vscode;
    $('files').replaceChildren();
    selected=msg.choices||Object.fromEntries(data.files.map(f=>[f.id,Array(f.count).fill(0)]));
    $('mode').textContent=({live:'已写入 · 待审阅',proposal:'草稿 · 未写入',demo:'演示 · 不写文件'})[data.mode];
    hint(data.mode==='live'?'按段选择 Keep 或 Undo。应用后，未选的改动继续待审。':data.mode==='demo'?'按段选择 Keep 或 Undo。这里使用示例文本，不会读写项目。':'按段选择 Keep 或 Undo。点击应用后才会写入。');
    $('total').textContent=data.files.length;
    data.files.forEach((f,i)=>{
      const name=f.path.split('/').pop();
      const link=btn('','file',()=>open(i));link.title=f.path;
      link.append(make('span',''),make('b','',name),make('small','',f.path.slice(0,-name.length)||'./'));
      $('files').append(link);

    });
    main.hidden=false;
    const requested=vscode?msg.index:Number(location.hash.slice(1).split('~')[1]||0);
    open(Number.isInteger(requested)&&data.files[requested]?requested:0,msg.row||0);
    if(msg.shared){
      shared=true;revision=msg.revision;link(msg);
      if(vscode)return;
      timer=setInterval(async()=>{
        if(locked||polling||syncing||finished)return;
        polling=true;
        try{await send('state');failures=0}
        catch{
          if(++failures>=3&&!finished){
            clearInterval(timer);locked=finished=true;
            $('linked').textContent='';$('mode').textContent='会话已关闭';
            $('apply').textContent='已关闭';
            hint('连接已结束，请检查最新文件。若需要继续，请重新生成草稿。','error');refresh();
          }
        }finally{polling=false}
      },750);
    }
  }
  function link(msg){
    const el=$('linked');
    el.textContent=msg.dirty?'VS Code 有未保存的编辑':msg.connected?'● VS Code 已连接':'';
    el.className=msg.dirty?'warn':'';
  }
  async function sync(){
    if(!shared||syncing||finished)return;
    syncing=true;refresh();
    if(vscode){vscode.postMessage({kind:"select",revision,choices:selected});return}
    try{
      const choices=selected;
      const response=await fetch('/select',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Key':key},body:JSON.stringify({revision,choices})});
      if(!response.ok)throw Error((await response.text())||'会话已关闭');
      receive(await response.json());
    }catch(e){fail(e)}
    finally{syncing=false;refresh()}
  }
  const withoutEol=s=>s.replace(/\r?\n$/,'');
  function highlight(el,value){
    const re=/(\/\/.*|# .*|"(?:[^"\\]|\\.)*"|'[^'\n]*'|\b(?:fn|pub|mod|class|def|function|let|var|const|use|from|import|async|await|return|if|else|mut|for|export|match|in|false|true|struct|enum|new|type|while)\b|\b[A-Z][a-zA-Z0-9_]*\b|\b[0-9]+\b)/g;
    let pos=0;
    for(const m of value.matchAll(re)){
      if(m.index>pos)el.append(value.slice(pos,m.index));
      const token=m[0],c=token[0],cls='/#'.includes(c)?'comment':"'\"".includes(c)?'str':/[A-Z]/.test(c)?'typ':/\d/.test(c)?'num':'kw';
      el.append(make('i',cls,token));pos=m.index+token.length;
    }
    el.append(value.slice(pos));
  }
  function line(r,type){
    const del=type==='del',add=type==='add';
    const el=make('div','line '+type),code=make('code');
    el.append(make('span','',del?r.a+1:r.b+1),make('span','',del?'−':add?'+':''),code);
    if(r.same!==undefined)highlight(code,withoutEol(r.same));
    else{
      const a=withoutEol(del?r.old:r.next),b=withoutEol((del?r.next:r.old)||'');
      let l=0,h=0;
      while(l<a.length&&a[l]===b[l])l++;
      while(h<a.length-l&&h<b.length-l&&a[a.length-h-1]===b[b.length-h-1])h++;
      if(a===b){code.append(a,make('mark','',(del?r.old:r.next).endsWith('\r\n')?' CRLF':(del?r.old:r.next).endsWith('\n')?' LF':' 无换行'))}
      else if(b && l+h>1)code.append(a.slice(0,l),make('mark','',a.slice(l,a.length-h)),a.slice(a.length-h));
      else code.append(a||' ');
    }
    return el;
  }
  function choose(indices,v){
    if(locked||syncing)return;
    const next=indices.every(i=>picks()[i]===v)?0:v;
    indices.forEach(i=>picks()[i]=next);
    active=indices[0];refresh();sync();
  }
  function tools(ids){
    const bar=make('div','controls');
    const undo=btn('Undo','minus',()=>choose(ids,-1));
    const keep=btn('Keep','plus',()=>choose(ids,1));
    undo.append(make('kbd','','⌘N'));keep.append(make('kbd','','⌘Y'));
    undo.disabled=keep.disabled=locked;
    bar.append(make('span','',ids.length>1?ids.length+' 行':''),undo,keep);return bar;
  }
  function open(i,idx=0){
    fileIndex=i;active=idx;
    $('filename').textContent=file().path.split('/').pop();
    document.title=$('filename').textContent+' · Inline Review';
    $('path').textContent=file().path.split('/').join('  ›  ');$('path').title=file().path;
    if(vscode&&shared)vscode.postMessage({kind:'file',index:i});
    draw();refresh();scrollToActive();
  }
  // Keep unchanged source nodes (including highlighted tokens) in place.
  // Only the pending edits own controls and colored lines.
  let units=[],nodes=[],pending=[],displayed=null;
  let allGroups=new Map(),groupByIndex=[],pendingByIndex=new Map();
  function draw(){
    const frag=document.createDocumentFragment();
    units=[];displayed=null;allGroups=new Map();groupByIndex=[];
    nodes=file().rows.map(r=>{
      if(r.same!==undefined){
        const el=line(r,'');frag.append(el);return el;
      }
      const node=make('div','');
      if(!allGroups.has(r.group))allGroups.set(r.group,[]);
      allGroups.get(r.group).push(r.index);
      groupByIndex[r.index]=r.group;
      node.dataset.index=r.index;
      units[r.index]=node;frag.append(node);return node;
    });
    $('editor').replaceChildren(frag);
  }
  function resolvedLine(row,index){
    const el=line(row,''),number=el.firstChild;
    number.className='reconsider';
    number.title='点行号重新选择这段修改';
    number.tabIndex=0;
    number.setAttribute('role','button');
    number.setAttribute('aria-label','重新选择第 '+(row.b+1)+' 行所在的改动段');
    number.onclick=e=>{e.stopPropagation();choose(allGroups.get(groupByIndex[index]),0)};
    number.onkeydown=e=>{
      if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();number.click()}
    };
    return el;
  }
  function project(){
    const values=picks();
    if(displayed&&values.every((v,i)=>displayed[i]===v))return;
    const plan=previewRows(file().rows,values);
    pending=[];pendingByIndex=new Map();
    for(const ids of plan.groups.values()){
      pending.push(ids[0]);
      for(const id of ids)pendingByIndex.set(id,ids);
    }
    const {original,proposed}=plan;
    $('length').textContent='全文 · '+(original===proposed?original:original+' → '+proposed)+' 行';
    plan.rows.forEach((r,n)=>{
      const unit=nodes[n],idx=file().rows[n].index;
      if(idx===undefined){
        if(unit.firstChild.textContent!==String(r.b+1))unit.firstChild.textContent=r.b+1;
        return;
      }
      unit.replaceChildren();
      unit.hidden=!r;unit.className='';unit.onclick=null;
      if(!r)return;
      if(r.same!==undefined){
        unit.append(resolvedLine(r,idx));return;
      }
      const ids=plan.groups.get(r.group);
      const chunk=plan.chunks.get(r.index);
      if(!chunk){unit.hidden=true;return}
      unit.className='unit';
      unit.onclick=()=>{active=ids[0];refresh()};
      for(const row of chunk)if(row.old!==null)unit.append(line(row,'del'));
      for(const row of chunk)if(row.next!==null)unit.append(line(row,'add'));
      if(chunk.at(-1).index===ids.at(-1))unit.append(tools(ids));
    });
    displayed=values.slice();
    if(pending.length)active=pendingByIndex.get(active)?.[0]??pending.find(i=>i>active)??pending[0];
    map.load();
    if(testing)measure();
  }
  function measure(){
    const editor=$('editor');
    // Check the actual webview cascade, including styles supplied by VS Code.
    const paint=selector=>{
      const row=editor.querySelector(selector);
      if(!row)return null;
      const text=getComputedStyle(row.lastElementChild);
      return {row:getComputedStyle(row).backgroundColor, text:text.backgroundColor,
        radius:text.borderRadius, padding:text.padding};
    };
    const actionsRow=editor.querySelector('.unit .controls');
    const area=actionsRow?.parentElement;
    const rect=el=>el.getBoundingClientRect();
    const undo=area?.querySelector('.controls .minus'),keep=area?.querySelector('.controls .plus');
    const actions=area&&{
      rows:editor.querySelectorAll('.unit .controls').length,
      width:rect(keep).width,height:rect(keep).height,
      right:rect(area).right-rect(keep).right,
      below:rect(keep).top>=rect(actionsRow.previousElementSibling).bottom,
      undoFirst:rect(undo).right<=rect(keep).left
    };
    const canvas=$('map');
    const colors=x=>{
      const pixels=canvas.getContext('2d').getImageData(x,0,1,canvas.height).data;
      let result='',last='';
      for(let i=0;i<pixels.length;i+=4){
        const r=pixels[i],g=pixels[i+1];
        const next=r>150&&r-g>65?'R':g>135&&g-r>60?'G':'';
        if(next!==last)result+=next;
        last=next;
      }
      return result;
    };
    const stripes=[colors(4),colors(canvas.width-5)];
    const decided=Array.from(editor.querySelectorAll('.reconsider'),n=>Number(n.textContent));
    vscode.postMessage({kind:'ready',stripes,decided,lines:editor.querySelectorAll('.line').length,map:$('map').width,actions,
      paint:{normal:paint('.line:not(.del):not(.add)'),del:paint('.line.del'),add:paint('.line.add')}});
  }
  function refresh(){
    project();
    const all=Object.values(selected).flat(),remaining=all.filter(x=>!x).length,yes=all.filter(x=>x===1).length;
    $('summary').textContent=(finished&&data.mode!=='live'?'未选 ':'待选 ')+remaining+'　保留 '+yes+'　撤销 '+(all.length-yes-remaining);
    $('rejectFile').setAttribute('aria-pressed',picks().every(x=>x===-1));
    $('keepFile').setAttribute('aria-pressed',picks().every(x=>x===1));
    $('where').textContent=pending.length?(pending.indexOf(active)+1)+' / '+pending.length:'已选完';
    $('prev').disabled=$('next').disabled=remaining===0;
    Array.from($('files').children).forEach((b,i)=>{
      b.classList.toggle('active',i===fileIndex);
      const rest=selected[data.files[i].id].filter(x=>x===0).length;
      b.firstChild.textContent=rest?rest+' 行':'✓';
    });
    for(const [i,ids] of pendingByIndex)units[i].classList.toggle('focus',ids[0]===active);
    $('hint').hidden=!$('hint').className;
    $('reset').hidden=remaining===all.length||finished;
    $('apply').hidden=false;
    $('apply').disabled=locked||syncing||remaining===all.length;
    $('reset').disabled=locked||syncing||remaining===all.length;
    if(!finished)$('apply').textContent=locked?'处理中…':data.mode==='live'?'应用选择':yes?'应用 '+yes+' 行':remaining===all.length?'应用选择':'不写入并结束';
  }
  function scrollToActive(){
    const unit=units[active];
    if(unit&&!unit.hidden)unit.scrollIntoView({block:'center'});
  }
  function decide(value){
    const ids=pendingByIndex.get(active);
    if(locked||syncing||!ids)return;
    choose(ids,value);
    if(pending.length)scrollToActive();
  }
  function step(n){
    const next=pending[pending.indexOf(active)+n];
    if(next!==undefined){active=next;refresh();scrollToActive();return}
    const total=data.files.length;
    for(let k=1;k<=total;k++){
      const i=(fileIndex+n*k+total)%total,values=selected[data.files[i].id];
      const idx=n>0?values.indexOf(0):values.lastIndexOf(0);
      if(idx<0)continue;
      if(i===fileIndex){active=idx;refresh();scrollToActive()}
      else open(i,idx);
      return;
    }
  }
  $('prev').onclick=()=>step(-1);$('next').onclick=()=>step(1);
  $('reset').onclick=()=>{if(!locked&&!syncing){Object.values(selected).forEach(v=>v.fill(0));refresh();sync()}};
  $('rejectFile').onclick=()=>choose(picks().map((_,i)=>i),-1);
  $('keepFile').onclick=()=>choose(picks().map((_,i)=>i),1);
  $('apply').onclick=()=>{
    if(locked||syncing)return;
    locked=true;refresh();
    if(data.mode==='demo')receive({kind:'done',message:'演示完成。未修改任何文件。刷新页面可重试。'});
    else send('apply',{choices:selected,revision}).catch(fail);
  };
  addEventListener('keydown',e=>{
    // Leave file search (Cmd/Ctrl+P) to the host application.
    if(picker.open)return;
    if(data&&!locked&&!syncing&&(e.metaKey||e.ctrlKey)&&!e.altKey&&!e.shiftKey&&!e.repeat){
      const key=e.key.toLowerCase();
      if(key==='enter'){e.preventDefault();$('keepFile').click();return}
      if(key==='y'||key==='n'){e.preventDefault();decide(key==='y'?1:-1);return}
    }
    if(!data||locked||syncing||e.ctrlKey||e.altKey||e.metaKey||e.target.tagName==='SELECT')return;
    const k=e.key.toLowerCase();
    if(k==='j'||k==='k')step(k==='j'?1:-1);
    if((k==='n'||k==='y')&&!e.repeat){decide(k==='y'?1:-1)}
  });
  if(vscode)window.addEventListener('message',e=>receive(e.data));
  if(window.reviewSample)receive({kind:'init',data:window.reviewSample});
  else send('init').catch(fail);
})();
