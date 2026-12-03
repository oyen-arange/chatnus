import { Req, isLoopbackClient } from './http';
import { TOKEN } from './config';
import { clientState } from './gateway';
import { getAll } from './skills';
import { sysInfo } from './system';

const esc = (o: unknown) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/**
 * /nus-boot.js: dimuat frontend paling awal. Isinya konfigurasi backend (URL, info OS) dan - hanya bila
 * dimuat dari halaman yang sama (Sec-Fetch-Site: same-origin) oleh klien loopback tanpa proxy - token + state tersimpan.
 * Situs lain tidak bisa menyisipkan <script src="http://localhost:8787/nus-boot.js"> untuk mencuri token.
 */
export function bootScript(req: Req): string {
  const trusted = isLoopbackClient(req) && req.headers['sec-fetch-site'] === 'same-origin';
  const s = sysInfo();
  const gw = trusted ? ((clientState() as any)?.gw ?? null) : null;
  const B = { token: trusted ? TOKEN : null, env: s.env, platform: s.platform, termux: s.termux, gw, skills: trusted ? getAll() : null };
  return `(function(){var B=${esc(B)};B.url=location.origin;window.NUS_BOOT=B;
try{var LS=localStorage,OLD=/instabox\\.tech/,U=function(u){return String(u||'').replace(/\\/+$/,'')};
if(B.token){
 var raw=LS.getItem('chatnus_ai_settings');
 if(raw){var s=JSON.parse(raw),ch=false,fix=function(o){if(o&&(OLD.test(o.url||'')||U(o.url)===B.url)&&(U(o.url)!==B.url||o.tok!==B.token)){o.url=B.url;o.tok=B.token;ch=true}};
  if(!s.remote||OLD.test(s.remote)){s.remote=B.url;ch=true}
  if(U(s.remote)===B.url&&s.rtoken!==B.token){s.rtoken=B.token;ch=true}
  if(s.conn)fix(s.conn.srv);
  if(s.agents)for(var id in s.agents)fix(s.agents[id]);
  if(ch)LS.setItem('chatnus_ai_settings',JSON.stringify(s))}
 var K='chatnus_gw_v1',g=null;try{g=JSON.parse(LS.getItem(K)||'null')}catch(e){}
 if(!g&&B.gw){g=B.gw;g.url=B.url;g.tok=B.token;LS.setItem(K,JSON.stringify(g))}
 else if(g){var gu=U(g.url);if((!gu||gu==='http://localhost:8787'||gu===B.url||OLD.test(gu))&&(gu!==B.url||g.tok!==B.token)){g.url=B.url;g.tok=B.token;LS.setItem(K,JSON.stringify(g))}}
 var last='',timer,H={'Content-Type':'application/json',Authorization:'Bearer '+B.token};
 var push=function(){try{var it=(JSON.parse(LS.getItem('chatnus_ai_settings')||'{}').skills)||[],sig=JSON.stringify(it);if(sig===last)return;last=sig;
  fetch(B.url+'/skills',{method:'PUT',headers:H,body:JSON.stringify({items:it})}).then(function(r){return r.json()}).then(function(j){if(j&&j.rev)LS.setItem('nus_skills_rev',String(j.rev))}).catch(function(){})}catch(e){}};
 var si=Storage.prototype.setItem;
 Storage.prototype.setItem=function(k){var r=si.apply(this,arguments);if(k==='chatnus_ai_settings'&&this===window.localStorage){clearTimeout(timer);timer=setTimeout(push,800)}return r};
 var n=0,t=setInterval(function(){if(!(window.IB&&window.IB.S)){if(++n>300)clearInterval(t);return}clearInterval(t);
  var rev=+LS.getItem('nus_skills_rev')||0;
  if(B.skills&&B.skills.rev>rev){IB.S.skills=B.skills.items;last=JSON.stringify(B.skills.items);LS.setItem('nus_skills_rev',String(B.skills.rev));IB.sv()}else push()},100);
}}catch(e){console.error('nus-boot',e)}})();
`;
}
