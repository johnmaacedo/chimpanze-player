// Gera o RIFE 4.26 que preserva a resolução: a rede acha o movimento numa cópia reduzida, e o quadro
// final é montado com os pontos da imagem original, em tamanho cheio.
// Uso: node tools/rife-fullres.js rife_v4.26.onnx saida.onnx 2 bilinear
// (o arquivo de entrada é o models/rife_v2 do projeto vs-mlrt)
const O=require('./onnx.js'),fs=require('fs');const [,,inp,outp,F0,mode='bilinear']=process.argv;const F=Number(F0);
const m=O.parse(fs.readFileSync(inp));const gi=m.findIndex(x=>x[0]===7);let g=O.parse(m[gi][2]);
const nodes=g.filter(x=>x[0]===1).map(x=>({e:x,n:O.node(x[2])}));
const drop=new Set(['/Reshape_25','/Mul_19','/Add_8','/Transpose_5','/GridSample_4','/Sigmoid','/Split_5','/Mul_20','/Constant_107','/Sub_7','/Mul_21','/Add_9','/Pad_1']);
const P='ONNXTRT_Broadcast_hr/'; // o prefixo faz estas camadas rodarem em 32 bits (regra já usada pelo vsmlrt)
const C=[],T=(n,d,t,a)=>{C.push([5,2,O.mkT('hr_'+n,d,t,a)]);return 'hr_'+n};let k=0;const N=(op,ins,at,nout=1)=>{const id='hr_'+op+(k++);const outs=nout===1?[id]:Array.from({length:nout},(_,i)=>id+'_'+i);L.push(O.mkN(op,ins,outs,P+op+k,at));return nout===1?id:outs};
let L=[];const lin={mode:'linear',coordinate_transformation_mode:'half_pixel',nearest_mode:'floor'};
// começo: reduz só o que a rede usa para achar o movimento
let small='input';const pre=[];
if(F!==1){small=N('Resize',['input','',T('down',[4],1,[1,1,1/F,1/F])],lin);pre.push(...L);L=[]}
// fim: movimento e máscara voltam ao tamanho cheio e são aplicados na imagem original
let flow=N('Pad',['/Add_7_output_0','/Cast_9_output_0'],{mode:'constant'}),mask=N('Pad',['/block4/Split_output_1','/Cast_9_output_0'],{mode:'constant'});
const shp=N('Shape',['input']);const i64=(n,a)=>T(n,[a.length],7,a);
const HW=N('Slice',[shp,i64('s2',[2]),i64('s4',[4]),i64('ax0',[0])]);
if(F!==1){flow=N('Resize',[flow,'','',N('Concat',[i64('b14',[1,4]),HW],{axis:0})],lin);mask=N('Resize',[mask,'','',N('Concat',[i64('b11',[1,1]),HW],{axis:0})],lin);flow=N('Mul',[flow,T('F',[],1,[F])])}
flow=N('Reshape',[flow,N('Concat',[i64('b22',[2,2]),HW],{axis:0})],{allowzero:0});
const sc=(i)=>N('Gather',[shp,T('i'+i,[],7,[i])],{axis:0});const H=sc(2),W=sc(3);
const axis=(D,sh)=>N('Reshape',[N('Cast',[N('Range',[T('z'+sh,[],7,[0]),D,T('u'+sh,[],7,[1])],{})],{to:1}),i64('r'+sh,sh==='x'?[1,1,1,-1]:[1,1,-1,1])],{allowzero:0});
const [fx,fy]=N('Split',[flow,i64('sp11',[1,1])],{axis:1},2);
const norm=(D,f,ax)=>{const d=N('Cast',[N('Sub',[D,T('one'+ax,[],7,[1])],{})],{to:1});const p=N('Add',[axis(D,ax),f],{});return N('Sub',[N('Div',[N('Mul',[p,T('two'+ax,[],1,[2])],{}),d],{}),T('onef'+ax,[],1,[1])],{})};
const grid=N('Transpose',[N('Concat',[norm(W,fx,'x'),norm(H,fy,'y')],{axis:1})],{perm:[0,2,3,1]});
const [img]=N('Split',['input',i64('sp61',[6,1])],{axis:1},2);
const pair=N('Reshape',[img,N('Concat',[i64('b23',[2,3]),HW],{axis:0})],{allowzero:0});
const warped=N('GridSample',[pair,grid],{mode,padding_mode:'border',align_corners:1});
const [a,b]=N('Split',[warped,i64('spb',[1,1])],{axis:0},2);
const s=N('Sigmoid',[mask],{});
let merged=N('Add',[N('Mul',[a,s],{}),N('Mul',[b,N('Sub',[T('onem',[],1,[1]),s],{})],{})],{});
L.push(O.mkN('Clip',[merged,T('lo',[],1,[0]),T('hi',[],1,[1])],['output'],P+'out'));
const body=nodes.filter(x=>!drop.has(x.n.name)).map(({e,n})=>{if(!n.in.includes('input')||small==='input')return e;return [1,2,O.ser(n.raw.map(([f,w,v])=>f===1&&Buffer.from(v).toString()==='input'?O.S(1,small):[f,w,v]))]});
const rest=g.filter(x=>x[0]!==1);
m[gi]=[7,2,O.ser([...pre,...body,...L,...rest,...C])];fs.writeFileSync(outp,O.ser(m));console.log(outp,'nós',pre.length+body.length+L.length);
