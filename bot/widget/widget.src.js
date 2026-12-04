// Исходник скрипта виджета (читаемый). В Telegram уходит минифицированный widget.min.js: node bot/widget/build.mjs.
// Спрайты: Kenney Tiny Dungeon (CC0), см. CREDITS.md. Палитра PL, левые половины SP зеркалятся.
var W=window.TelegramWidget,E,L,v='m',ps=-1,busy=0,fl=[],pv={},bt=0,C=$('c'),X=C.getContext('2d'),w=C.width=C.clientWidth||340,hh=C.height=230;
function j(x){try{return JSON.parse(x||'null')}catch(e){return null}}
function h(t){return String(t==null?'':t).replace(/[&<>"]/g,function(c){return'&#'+c.charCodeAt(0)+';'})}
function $(i){return document.getElementById(i)}
function pc(a,m){return m?Math.max(0,Math.min(100,Math.round(a/m*100))):0}
function send(cd,cmd){if(!W||busy)return;busy=1;W.request('t1|'+cd.k+'|'+cd.s+'|'+cmd).then(function(r){busy=0;if(r&&r.result)$('f').textContent=r.result},function(){busy=0;$('f').textContent='Ошибка'})}
function btn(t,cmd,c){return'<button class="'+(c||'')+'" data-c="'+cmd+'">'+h(t)+'</button>'}
function qs(Z,k,f){return div('q',Z.map(function(z,i){return btn(z[1]+' '+z[2],k+z[0],f(z,i)?'':'o')}).join(''))}
function ax(k,n){return w/2+(k-(n-1)/2)*92+(n>1?0:70)}
function div(c,t){return'<div class="'+c+'">'+t+'</div>'}
function ci(x,y,r,f){X.fillStyle=f;X.beginPath();X.arc(x,y,r,0,7);X.fill()}
function re(x,y,a,b,f){X.fillStyle=f;X.fillRect(x,y,a,b)}
function tx(s,x,y,f,z){X.fillStyle=f;X.font=z+'px system-ui';X.fillText(s,x,y)}
function hb(x,y,a,q,m,f){re(x-a/2,y,a,5,'#000a');re(x-a/2,y,a*(m?Math.max(0,q/m):0),5,f)}
var PL={a:'#3f2631',b:'#c0cbdc',c:'#8b9bb4',d:'#52607c',e:'#bd6c4a',f:'#763b36',g:'#f7c282',h:'#262b44',j:'#eaa56c',k:'#9b4ca3',l:'#d176d0',m:'#e84537'},SP=['......../......aa/....aaaa/...aaaab/..aaacbb/..aadcbb/..aacccc/..aaccac/..aaccac/..aacccc/.aabbaaa/aaabbcbb/aaddccbd/aaddaeee/aaaaadda/.aaaabba','......aa/....aaaa/...aaaae/..aaafee/..aafeee/..aaeege/..aaeggg/..aagghg/..aajghj/..aaajjg/.aaagfee/aaagggaa/aaggjgge/aaggaeee/aaaaaffa/.aaaaeea','......../....aaaa/...aaaaa/..aaafge/..aaegeg/.aaaeege/.aafeeee/.aaeeehg/.aaeeghg/.aaeeggg/.aaeeegg/aaageejj/aagggekk/aaggaell/aaaaakkk/.aaakkkk','...aaaaaa......./..aaaaaaaaa...../.aaaeeeeaaaa..../.aaeafeeeeaaaa../.aaaaeeeeeeaaaa./.aaejjjjjjjjeaa./.aajeaaaaaaejaa./.aaeeaaaaaaeeaa./.aaeeamaaameeaa./.aafeaabbbaefa../aaaaeacaaaceaaa./aaggeebbbbbeggaa/aaggeebbbbbeggaa/aaeeaebbbbbaeeaa/aaeeaeebbbeaeeaa/.aaaeebbbeeaaaa.','......../....aaaa/...aaaaa/..aaacbb/..aacbbb/..aabbbb/..aabbaa/..aabbaa/.aaabbbb/aaaabbba/aababbba/aabbcbba/aabbcbbb/aabbabbb/aaabaacc/.aaaabbb'];
function sp(i,x,y,z){var r=SP[i].split('/'),q,m,c;r.forEach(function(s,Y){if(s.length<9)s+=s.split('').reverse().join('');for(q=0;q<s.length;q=m){c=s[q];for(m=q;s[m]==c;m++);if(c!='.')re(x+q*z,y+Y*z,(m-q)*z,z,PL[c])}})}
function hx(i,n){return(i+1)*w/(n+1)}
function bg(t,cd){var p=cd.p,x,y,rg=cd.b&&cd.b[3],c=[['#3a2418','#120a0a'],['#1c2a40','#0b0f18'],[rg?'#5a1020':'#2b1450','#0b0716'],cd.o==1?['#7a5a20','#2a1c08']:['#1a1a22','#050508'],['#3a2418','#120a0a']][p],g=X.createLinearGradient(0,0,0,hh),i,f;
g.addColorStop(0,c[0]);g.addColorStop(1,c[1]);X.fillStyle=g;X.fillRect(0,0,w,hh);

re(0,hh-52,w,52,'#0009');
for(i=p==1?0:1;i<(p==1?2:2);i++){f=Math.sin(t/90+i*3)*2;x=p==1?i*(w-24)+12:w/2;y=p==1?96:hh-70;if(p!=2&&p!=3||cd.o==1)ci(x,y,10+f,'#f93')}}
function S(){if(!L)return;var t=Date.now(),cd=L.cd,p=cd.p,H=cd.h||[],n=H.length,B=cd.b,i,s;X.textAlign='center';bg(t,cd);
if(B&&(p==2||p==4)){s=Math.max(0,1-(t-bt)/300)*4*Math.sin(t);var y0=40+Math.sin(t/500)*3;sp(3,w/2-40+s,y0,5);hb(w/2,6,w-16,B[0],B[1],B[3]?'#f80':'#e44');X.textAlign='left';tx((L.pd.bn||'Босс')+' '+B[0]+'/'+B[1],8,24,'#fed',11);X.textAlign='center';
(cd.a||[]).forEach(function(q,k,A){var x=ax(k,A.length),y=88+Math.sin(t/300+k)*2;X.globalAlpha=q?1:.35;sp(4,x-24,y,3);hb(x,y+48,34,q,E.AH,'#f0b45e');X.globalAlpha=1})}
if(p==1){var e=cd.e||['👺','',1],c=e[2];for(i=0;i<c;i++){X.font='36px serif';X.fillText(e[0],hx(i,c),112+Math.sin(t/350+i*2)*3)}}
H.forEach(function(x,i){var X0=hx(i,n),d=x[2]<=0,yy=d?-42:134+Math.sin(t/400+i)*1.5,a=x[0];if(i==L.me)re(X0-18,186,36,3,'#eb6');X.save();X.translate(X0,d?182:0);if(d)X.rotate(-1.45);X.globalAlpha=d?.45:1;sp(a,-24,yy,3);X.restore();if(!d)hb(X0,190,34,x[2],x[3],pc(x[2],x[3])<35?'#d4545e':'#3fbf8a');tx((L.pd.n||[])[i]||E.A[a][2],X0,214,'#fed',10);if(x[4]&&p!=0&&p!=3)tx('✓',X0,134,'#7da',14)});
fl=fl.filter(function(f){return t-f.t<1100});fl.forEach(function(f){var a=(t-f.t)/1100;X.globalAlpha=1-a;tx(f.s,f.x,f.y-a*34,f.c,15);X.globalAlpha=1})}
function dm(k,a,x,y){var o=pv[k];pv[k]=a;if(o!=null&&o!=a){fl.push({x:x,y:y,t:Date.now(),s:(a>o?'+':'−')+Math.abs(a-o),c:a>o?'#7da':'#f77'});if(k=='b')bt=Date.now()}}
function go(){var cd=j(W&&W.chatData);if(!cd){$('app').innerHTML='…';return}draw(cd,j(W&&W.publicData)||{})}
function draw(cd,pd){E=cd.E;var H=cd.h||[],n=H.length,me=W&&W.viewer&&pd.i?pd.i.indexOf(String(W.viewer.id)):-1,p=cd.p,B=cd.b,o=[],a='',it='',x,
bd=['Сбор отряда','Комната '+cd.st+'/'+E.R,'Босс · раунд '+cd.st+'/'+E.B,cd.o==1?'🏆 Победа':cd.o==2?'💀 Поражение':'Рейд отменён','Перерыв'][p],
d=new Date(cd.d*1000),ft=p<3||p==4?'⏳ до '+('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2)+(p?' · или все сходят':''):'Новый рейд: /raid';
if(cd.s!=ps){ps=cd.s;v='m'}
H.forEach(function(q,i){dm('h'+i,q[2],hx(i,n),150)});if(B)dm('b',B[0],w/2,70);(cd.a||[]).forEach(function(q,i,A){dm('a'+i,q,ax(i,A.length),100)});
L={cd:cd,pd:pd,me:me};
$('hd').innerHTML='<span class="chip">'+bd+'</span>';
var m=H[me];
if(v=='a'&&m){o.push(div('g',btn('← Назад','','bk')+div('chip','Действие')));
if(p==1)o.push(div('lb','Действие в комнате')+div('g',(pd.ac||[]).map(function(z){return btn(z[1]+' '+z[2],'O'+z[0],'vt')}).join('')));
if(p==2){o.push(div('lb','Умение')+qs([['0','','—'],['1','',E.K[m[0]][0]],['2','',E.K[m[0]][1]]],'K',function(z){return m[5]==z[0]}));
if((cd.a||[]).some(function(q){return q}))o.push(div('lb','Цель')+qs([['B','💀',pd.bn||'Босс'],['A','🦴',pd.an||'Слуги']],'G',function(z,i){return m[7]==i}))}
o.push(div('lb','Стойка')+qs(E.P,'P',function(z,i){return m[1]==i}));
if(p==2)o.push(div('g',btn('✅ Готов','R','rd')))}
else{if(p==2&&B&&B[2]>=0)o.push(div('om','<b>⚠️ '+h(pd.ol)+'</b><span>'+h(pd.om||'')+'</span>'));
else if(pd.x)o.push(div('x',h(pd.x)));
if(p==0)o.push(qs(E.A,'J',function(z,i){return m&&m[0]==i})+div('g',btn('▶️ Начать рейд','S','rd')));
if(p==4)o.push(div('g',btn('▶️ Дальше','N','rd')));
if((p==1||p==2)&&m)o.push(div('g',btn('⚔️ Действие','','rd')));
}
o.push('<div class="ft" id="f">'+ft+'</div>');
$('app').innerHTML=o.join('');
[].forEach.call($('app').querySelectorAll('button'),function(b){if(!W||W.isPreview)b.disabled=true;b.onclick=function(){var c=b.getAttribute('data-c'),k=b.className;if(c)send(cd,c);v=k=='bk'?'m':!c?'a':k=='vt'||c=='R'?'m':v;draw(cd,pd)}})}
if(W){W.onEvent('chatDataChanged',go);W.onEvent('publicDataChanged',go);if(W.watchPublicData)try{W.watchPublicData()}catch(e){}}
go();setInterval(S,100);if(W&&W.ready)W.ready();
