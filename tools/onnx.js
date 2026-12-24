// leitor/escritor mínimo de protobuf + ONNX
const fs=require('fs');
function rv(b,p){let r=0n,s=0n;for(;;){const x=b[p++];r|=BigInt(x&127)<<s;if(!(x&128))break;s+=7n}return[r,p]}
function parse(b){const o=[];let p=0;while(p<b.length){let k;[k,p]=rv(b,p);const f=Number(k>>3n),w=Number(k&7n);if(w===0){let v;[v,p]=rv(b,p);o.push([f,0,v])}else if(w===2){let l;[l,p]=rv(b,p);l=Number(l);o.push([f,2,b.subarray(p,p+l)]);p+=l}else if(w===5){o.push([f,5,b.subarray(p,p+4)]);p+=4}else if(w===1){o.push([f,1,b.subarray(p,p+8)]);p+=8}else throw Error('wire '+w)}return o}
function wv(v){v=BigInt.asUintN(64,BigInt(v));const a=[];do{let x=Number(v&127n);v>>=7n;if(v)x|=128;a.push(x)}while(v);return Buffer.from(a)}
function ser(o){return Buffer.concat(o.flatMap(([f,w,v])=>w===0?[wv(f<<3),wv(v)]:w===2?[wv(f<<3|2),wv(v.length),v]:[wv(f<<3|w),v]))}
const S=(f,s)=>[f,2,Buffer.from(s)],str=(o,f)=>o.filter(x=>x[0]===f).map(x=>Buffer.from(x[2]).toString());
function tensor(b){const o=parse(b);const dims=o.filter(x=>x[0]===1).flatMap(x=>{if(x[1]===0)return[Number(x[2])];const r=[];let p=0;while(p<x[2].length){let v;[v,p]=rv(x[2],p);r.push(Number(v))}return r});const t=Number((o.find(x=>x[0]===2)||[0,0,0n])[2]);const raw=(o.find(x=>x[0]===9)||[])[2];const n=dims.reduce((a,b)=>a*b,1);let data=null;if(raw&&n<64){const b=Buffer.from(raw);data=[];for(let i=0;i<n;i++)data.push(t===1?b.readFloatLE(i*4):t===7?Number(b.readBigInt64LE(i*8)):t===10?'h'+b.readUInt16LE(i*2):t===6?b.readInt32LE(i*4):b[i])}return{dims,t,data,name:str(o,8)[0]}}
function attr(b){const o=parse(b);const r={name:str(o,1)[0]};for(const[f,w,v]of o){if(f===2)r.v=Buffer.from(v).readFloatLE(0);if(f===3)r.v=Number(BigInt.asIntN(64,v));if(f===4)r.v=Buffer.from(v).toString();if(f===5)r.v=tensor(v);if(f===8){(r.v=r.v||[]);if(w===0)r.v.push(Number(BigInt.asIntN(64,v)));else{let p=0;while(p<v.length){let q;[q,p]=rv(v,p);r.v.push(Number(BigInt.asIntN(64,q)))}}}if(f===7){r.v=r.v||[];for(let i=0;i<v.length;i+=4)r.v.push(Buffer.from(v).readFloatLE(i))}}return r}
function node(b){const o=parse(b);return{raw:o,in:str(o,1),out:str(o,2),name:str(o,3)[0]||'',op:str(o,4)[0],at:Object.fromEntries(o.filter(x=>x[0]===5).map(x=>{const a=attr(x[2]);return[a.name,a.v]}))}}
// construtores
const mkT=(name,dims,type,arr)=>{const b=Buffer.alloc(arr.length*(type===7?8:4));arr.forEach((x,i)=>type===7?b.writeBigInt64LE(BigInt(x),i*8):b.writeFloatLE(x,i*4));return ser([...dims.map(d=>[1,0,d]),[2,0,type],S(8,name),[9,2,b]])};
const mkA=(name,v)=>{const o=[S(1,name)];if(typeof v==='string')o.push(S(4,v),[20,0,3]);else if(Array.isArray(v))o.push(...v.map(x=>[8,0,x]),[20,0,7]);else if(v&&v.f!==undefined){const b=Buffer.alloc(4);b.writeFloatLE(v.f);o.push([2,5,b],[20,0,1])}else o.push([3,0,v],[20,0,2]);return ser(o)};
const mkN=(op,ins,outs,name,at={})=>[1,2,ser([...ins.map(x=>S(1,x)),...outs.map(x=>S(2,x)),S(3,name),S(4,op),...Object.entries(at).map(([k,v])=>[5,2,mkA(k,v)])])];
module.exports={parse,ser,S,str,tensor,node,mkT,mkA,mkN,wv};
