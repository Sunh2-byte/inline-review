'use strict';
// Allocate each changed source line its own vertical interval. The full-file
// map and the narrower change ruler share this projection for hit-testing.
function overviewLayout(types,height,scale=1){
  const pixels=Math.max(1,Math.floor(height*scale));
  const marks=types.reduce((n,x)=>n+(x?1:0),0);
  const plain=types.length-marks;
  const reserve=plain?Math.max(1,Math.round(pixels*0.58)):pixels;
  const ink=marks?Math.min(Math.round(6*scale),Math.max(1,Math.floor(reserve/marks))):0;
  const row=plain?Math.max(0,(pixels-ink*marks)/plain):0;
  let y=0;
  return types.map((type,i)=>{
    const top=Math.round(y);
    y+=type?(plain?ink:pixels/marks):row;
    const bottom=i===types.length-1?pixels:Math.round(y);
    const gap=type&&bottom-top>=4?Math.max(1,Math.floor(scale)):0;
    return {type,top:top/scale,bottom:bottom/scale,paint:Math.max(1,bottom-top-gap)/scale};
  });
}
function attachOverview(canvas,scroller,editor,navigate){
  const ctx=canvas.getContext('2d');
  const bg=document.createElement('canvas'),ink=bg.getContext('2d');
  const wordCache=new WeakMap();
  let lines=[],rows=[],layout=[],ratio=1,drag=false,frame=0;
  function reset(){
    ratio=Math.min(3,window.devicePixelRatio||1);
    const width=canvas.clientWidth,height=canvas.clientHeight;
    if(!width||!height)return;
    bg.width=canvas.width=Math.round(width*ratio);bg.height=canvas.height=Math.round(height*ratio);
    ink.setTransform(ratio,0,0,ratio,0,0);
    const ruler=width<65?8:11;
    const map=width-ruler-4;
    const step=Math.max(.45,(map-7)/99);
    layout=overviewLayout(rows.map(r=>r.type),height,ratio);
    ink.fillStyle=getComputedStyle(canvas).getPropertyValue('--map-bg').trim()||'#17191c';
    ink.fillRect(0,0,width,height);
    ink.fillStyle='#25282d';ink.fillRect(width-ruler-2,0,1,height);
    for(let i=0;i<rows.length;i++){
      const {type,words}=rows[i],{top,bottom,paint}=layout[i];
      if(type){
        // Draw each pending row across the code miniature and on its ruler.
        ink.fillStyle=type<0?'#f06a69':'#4ad58d';
        ink.globalAlpha=.8;ink.fillRect(0,top,map+1,paint);ink.globalAlpha=1;
        ink.fillRect(width-ruler+1,top,ruler-2,paint);
      }
      if(bottom-top<.33||map<10)continue;
      const h=Math.min(1.6,Math.max(.65,paint*.78));
      for(const w of words){
        const x=3+w.at*step;
        if(x>=map)break;
        ink.fillStyle=type?'#ffe5d399':w.color;
        ink.fillRect(x,top+Math.max(0,(paint-h)/2),Math.min(w.size*step,map-x),h);
      }
    }
    if(!lines.length)ctx.drawImage(bg,0,0);
    else paintViewport();
  }
  const offset=n=>lines[n].getBoundingClientRect().top-scroller.getBoundingClientRect().top+scroller.scrollTop;
  function lookup(top){
    let lo=0,hi=lines.length-1;
    while(lo<hi){
      const mid=(lo+hi+1)>>1;
      if(offset(mid)<=top)lo=mid;else hi=mid-1;
    }
    return lo;
  }
  function paintViewport(){
    frame=0;
    if(!layout.length||!lines.length||!canvas.clientHeight)return;
    const start=lookup(scroller.scrollTop),end=lookup(scroller.scrollTop+scroller.clientHeight);
    ctx.setTransform(1,0,0,1,0,0);ctx.drawImage(bg,0,0);
    ctx.setTransform(ratio,0,0,ratio,0,0);
    const top=layout[start]?.top||0;
    const height=Math.max(5,(layout[end]?.bottom||top)-top);
    ctx.fillStyle='#aec8ee20';ctx.fillRect(0,top,canvas.clientWidth-13,height);
    ctx.fillStyle='#b4c9e564';ctx.fillRect(0,top,2,height);
    ctx.fillStyle='#cad7ee6e';ctx.fillRect(canvas.clientWidth-2,top,2,height);
  }
  function point(e,go){
    if(!layout.length)return;
    const y=e.clientY-canvas.getBoundingClientRect().top;
    let lo=0,hi=layout.length-1;
    while(lo<hi){const m=(lo+hi)>>1;if(layout[m].bottom<=y)lo=m+1;else hi=m}
    const {type,idx,no}=rows[lo];
    canvas.title=(type===-1?'原文 · ':type===1?'建议 · ':'')+'第 '+no+' 行';
    if(go){
      if(type)navigate(idx);
      else scroller.scrollTop=offset(lo)-scroller.clientHeight/2;
    }
  }
  canvas.addEventListener('pointerdown',e=>{
    if(e.button!==0)return;
    e.preventDefault();drag=true;canvas.setPointerCapture(e.pointerId);point(e,true);
  });
  canvas.addEventListener('pointermove',e=>point(e,drag));
  canvas.addEventListener('lostpointercapture',()=>{drag=false});
  canvas.addEventListener('wheel',e=>{scroller.scrollTop+=e.deltaY;e.preventDefault()},{passive:false});
  scroller.addEventListener('scroll',()=>{if(!frame)frame=requestAnimationFrame(paintViewport)},{passive:true});
  new ResizeObserver(reset).observe(canvas);
  return {
    load(){
      lines=Array.from(editor.querySelectorAll('.line'));
      rows=lines.map(l=>{
        const type=l.classList.contains('del')?-1:l.classList.contains('add')?1:0;
        const words=wordCache.get(l)||tokens(l);
        return {type,idx:Number(l.parentElement.dataset.index),no:l.firstChild.textContent,words};
      });
      layout=[];reset();
    },
    resize:reset
  };
  function tokens(l){
    const words=[],text=l.lastElementChild.textContent.slice(0,135).replace(/\t/g,'    ');
    const comment=/^\s*(\/\/|# |\/\*)/.test(text);
    for(const m of text.matchAll(/\S+/g)){
      words.push({at:m.index,size:m[0].length,color:comment?'#83af737d':/^["']/.test(m[0])?'#ce977d9a':
        /^(fn|let|def|pub|use|mod|const|return|if)$/.test(m[0])?'#7bb9e399':'#b5bec880'});
    }
    wordCache.set(l,words);return words;
  }
}
if(typeof module!=='undefined'&&module.exports)module.exports={overviewLayout};
