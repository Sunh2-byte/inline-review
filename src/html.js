'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
function html(mode,sample){
  const asset=name=>fs.readFileSync(path.join(__dirname,'..','media','review.'+name),'utf8');
  const init=sample?'window.reviewSample='+JSON.stringify(sample).replaceAll('<','\\u003c')+';\n':'';
  return asset('html').replaceAll('@NONCE@',randomBytes(24).toString('hex'))
    .replace('@CONNECT@',mode==='http'?"'self'":"'none'")
    .replace('@STYLE@',()=>asset('css'))
    .replace('@SCRIPT@',()=>init+['preview.js','overview.js','review.js'].map(name=>fs.readFileSync(path.join(__dirname,'..','media',name),'utf8')).join('\n'));
}
module.exports={html};
