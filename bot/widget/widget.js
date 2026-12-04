// HTML-виджет доски рейда (sendWidget, Bot API 10.4).
// HTML виджета неизменяем: после отправки меняются только chat_data и public_data
// (editMessageWidgetData). Поэтому вся вёрстка тут, а состояние приходит данными:
//   chat_data   — toWidgetData(state) из движка: только числа (≤1024 байт)
//   public_data — тексты: сцена, подкол, имена, подписи вариантов (≤1024 байт, режем по приоритету)
// Нажатия идут через TelegramWidget.request(data) тем же протоколом t1|..., что и callback_data,
// бот отвечает answerWidgetQuery коротким текстом подтверждения.
import { content, toWidgetData, utf8Bytes } from '../../engine/src/index.js';

const { ARCHETYPES, PRESETS, BOSS_INTENTS, MODIFIERS, LIMITS } = content;

/** Таблицы перечислений в порядке WIDGET_ENUMS движка. */
function enums() {
  const presetKeys = Object.keys(PRESETS);
  return {
    A: Object.values(ARCHETYPES).map((a) => [a.code, a.emoji, a.label]),
    P: Object.values(PRESETS).map((p) => [p.code, p.emoji, p.label, p.hint]),
    I: Object.values(BOSS_INTENTS).map((i) => [i.label, i.hint, presetKeys.indexOf(i.counter)]),
    M: Object.values(MODIFIERS).map((m) => [m.label, m.desc, m.icon]),
    R: LIMITS.rooms,
    B: LIMITS.bossRounds,
  };
}

const CSS = `*{box-sizing:border-box;margin:0}body{font:var(--tg-text-font-size,14px)/1.35 system-ui,sans-serif;color:var(--tg-theme-text-color,#111);background:var(--tg-theme-bg-color,#fff);padding:10px}
h1{font-size:15px}.s{color:var(--tg-theme-hint-color,#888);font-size:12px}.c{margin:6px 0}.m{font-size:12px;font-style:italic;margin:4px 0}.x{font-style:italic;padding-left:8px;border-left:3px solid var(--tg-theme-hint-color,#aaa)}.md{font-size:12px;margin:4px 0}.pv{font-size:12px;padding:6px 8px;margin:4px 0 8px;border-radius:8px;background:var(--tg-theme-secondary-bg-color,#f2f2f2)}.hn{font-size:11px;color:var(--tg-theme-hint-color,#888);margin-top:4px;line-height:1.3}.ft{margin-top:8px;font-size:11px;color:var(--tg-theme-hint-color,#888)}
.r{display:flex;align-items:center;gap:6px;margin:3px 0;font-size:13px}.n{flex:0 0 34%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.b{flex:1;height:7px;border-radius:4px;background:var(--tg-theme-secondary-bg-color,#eee);overflow:hidden}.b i{display:block;height:100%;background:#3c9}
.boss i{background:#e54}.me{font-weight:600}.w{flex-basis:50%}.q{margin-top:2px}.g{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}
button{flex:1 1 30%;padding:7px 4px;border:0;border-radius:8px;font:inherit;font-size:13px;background:var(--tg-theme-button-color,#38f);color:var(--tg-theme-button-text-color,#fff)}
button.o{background:var(--tg-theme-secondary-bg-color,#eee);color:var(--tg-theme-text-color,#111)}button:disabled{opacity:.5}
#t{position:fixed;left:8px;right:8px;bottom:8px;padding:6px;border-radius:8px;background:#000c;color:#fff;font-size:12px;text-align:center;display:none}`;

// Скрипт виджета. Без сети, без внешних файлов. Работает и вне Telegram (тогда кнопки неактивны).
const SCRIPT = `
var W=window.TelegramWidget,E=__ENUMS__,busy=0;
function j(x){try{return JSON.parse(x||'null')}catch(e){return null}}
function h(t){return String(t==null?'':t).replace(/[&<>"]/g,function(c){return'&#'+c.charCodeAt(0)+';'})}
function bar(v,m,c){return'<div class="b '+(c||'')+'"><i style="width:'+(m?Math.max(0,Math.min(100,Math.round(v/m*100))):0)+'%"></i></div>'}
function toast(t){var e=document.getElementById('t');e.textContent=t;e.style.display='block';clearTimeout(toast.k);toast.k=setTimeout(function(){e.style.display='none'},2500)}
function send(cd,cmd){if(!W||busy)return;busy=1;W.request('t1|'+cd.k+'|'+cd.s+'|'+cmd).then(function(r){busy=0;if(r&&r.result)toast(r.result)},function(e){busy=0;toast(e&&e.code==='RATE_LIMITED'?'Слишком часто, подожди секунду':'Не получилось, попробуй ещё раз')})}
function btn(t,cmd,o){return'<button class="'+(o?'o':'')+'" data-c="'+cmd+'">'+h(t)+'</button>'}
function draw(){
var cd=j(W&&W.chatData),pd=j(W&&W.publicData)||{},el=document.getElementById('app');
if(!cd){el.innerHTML='<h1>ThreadRaid</h1><p class="s">Доска загружается…</p>';return}
var me=W&&W.viewer&&pd.i?pd.i.indexOf(String(W.viewer.id)):-1,H=cd.h||[],o=[];
var badge=cd.p===0?'Сбор отряда':cd.p===1?'Комната '+cd.st+'/'+E.R:cd.p===2?'Босс · раунд '+cd.st+'/'+E.B:cd.o===1?'🏆 Победа':cd.o===2?'💀 Поражение':'Рейд отменён';
var ft=badge;if(cd.p<3){var d=new Date(cd.d*1000);ft+=' · ⏳ до '+('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2)+(cd.p>0?' или когда сходят все':'')}
if((pd.lt||pd.r)&&cd.p>0)o.push('<div class="pv">'+(pd.lt?'<b>📜 '+h(pd.lt)+'</b>':'')+(pd.r?'<div>🎙 '+h(pd.r)+'</div>':'')+'</div>');
o.push('<h1>'+(cd.p===1?'🚪 ':cd.p===2?'💀 ':'')+h(pd.t||'ThreadRaid')+'</h1>');
if(pd.x&&cd.p>0&&cd.p<3)o.push('<p class="c x">'+h(pd.x)+'</p>');
if(cd.m>0&&cd.p>0&&cd.p<3)o.push('<p class="md">'+E.M[cd.m][2]+' <b>'+h(E.M[cd.m][0])+'</b>: '+h(E.M[cd.m][1])+'</p>');
if(cd.b){o.push('<div class="r"><span class="n w">💀 '+h(pd.bn||'Босс')+(cd.b[3]?' 🔥':'')+'</span>'+bar(cd.b[0],cd.b[1],'boss')+'<span>'+cd.b[0]+'</span></div>');
if(cd.p===2&&cd.b[2]>=0){var it=E.I[cd.b[2]];o.push('<p class="md">⚠️ Готовит <b>«'+h(it[0])+'»</b>: '+h(it[1])+'. Лучший ответ: <b>'+E.P[it[2]][1]+' '+h(E.P[it[2]][2])+'</b></p>')}}
if(!H.length)o.push('<p class="s">Отряд пуст. Выбери класс, чтобы вступить.</p>');
H.forEach(function(x,i){var a=E.A[x[0]],p=E.P[x[1]];o.push('<div class="r'+(i===me?' me':'')+'"><span class="n">'+a[1]+' '+h((pd.n||[])[i]||a[2])+'</span>'+bar(x[2],x[3])+'<span>'+x[2]+' '+p[1]+(cd.p===1||cd.p===2?(x[4]?' ✅':' ⌛'):'')+'</span></div>')});
var g=[],q=[];
if(cd.p===0){E.A.forEach(function(a){g.push(btn(a[1]+' '+a[2],'J'+a[0],me>=0&&E.A[H[me][0]][0]!==a[0]))});g.push(btn('▶️ Старт','S'))}
if(cd.p===1){var c=cd.c||[0,0],L=pd.c||['Вариант A','Вариант B'];g.push(btn('A: '+L[0]+(c[0]?' · '+c[0]:''),'VA'));g.push(btn('B: '+L[1]+(c[1]?' · '+c[1]:''),'VB'))}
if(cd.p<3&&(me>=0||cd.p===2)){E.P.forEach(function(p,i){q.push(btn(p[1]+' '+p[2],'P'+p[0],!(me>=0&&H[me][1]===i)))})}
if(cd.p===2)q.push(btn('✅ Оставить стойку','R',1));
if(g.length)o.push('<div class="g">'+g.join('')+'</div>');
if(q.length)o.push('<div class="s c">'+(cd.p===2?'Твой ход: выбери стойку':'Твоя стойка:')+'</div><div class="g q">'+q.join('')+'</div>');
if(q.length)o.push('<div class="hn">'+E.P.map(function(p){return p[1]+' '+h(p[2])+': '+h(p[3])}).join('<br>')+'</div>');
o.push('<div class="ft">'+ft+(cd.p===3?' · новый рейд: /raid':'')+'</div>');
el.innerHTML=o.join('');
Array.prototype.forEach.call(el.querySelectorAll('button'),function(b){if(!W||W.isPreview)b.disabled=true;b.onclick=function(){send(cd,b.getAttribute('data-c'))}});
}
if(W){W.onEvent('chatDataChanged',draw);W.onEvent('publicDataChanged',draw);W.onEvent('themeChanged',draw);if(W.watchPublicData)try{W.watchPublicData()}catch(e){}}
draw();if(W&&W.ready)W.ready();`;

/** Полный HTML виджета (неизменяемый, ≤32 КБ и ≤4 КБ после zlib). */
export function buildWidgetHtml() {
  const js = SCRIPT.replace('__ENUMS__', JSON.stringify(enums())).replace(/\n/g, '');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${CSS.replace(/\n/g, '')}</style></head><body><div id="app"></div><div id="t"></div><script>${js}</script></body></html>`;
}

export const WIDGET_SIZE = { height: 600 }; // максимум Telegram, контент без прокрутки

/**
 * Тексты для public_data. Режем по приоритету, пока не влезет в 1024 байта:
 * сначала итог прошлой фазы, потом подкол, потом укорачиваем сцену.
 */
export function buildWidgetPublicData(state, vm) {
  const d = {
    t: vm.header.title,
    bn: state.boss?.name ?? content.BOSS.name,
    x: vm.scene?.text ?? '',
    r: vm.roast ?? '',
    n: state.players.map((pl) => pl.name),
    i: state.players.map((pl) => pl.id),
    c: vm.vote ? vm.vote.options.map((o) => o.label) : undefined,
    lt: vm.last?.title ?? '',
  };
  const size = () => utf8Bytes(JSON.stringify(d));
  if (size() > 1024) d.lt = '';
  if (size() > 1024) d.r = '';
  while (size() > 1024 && d.x.length > 20) d.x = `${d.x.slice(0, d.x.length - 20)}…`;
  if (size() > 1024) d.n = d.n.map((nm) => nm.slice(0, 6));
  return JSON.stringify(d);
}

export function buildWidgetChatData(state) {
  return toWidgetData(state);
}
