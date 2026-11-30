// Mide y fotografía tres lugares a 1280×720 con GPU: arranque hasta el primer cuadro, FPS (p50/p95), llamadas de dibujo.
//   node apps/web/tools/medir-vista.mjs <html> <carpeta> [primera|tercera]
// Con `primera` o `tercera` fija esa cámara antes de medir. Imprime una tabla JSON e INDICE de capturas.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { run } from './harness.mjs';

const [file = 'apps/web/dist/mundo-catrucho-hd.html', out = 'capturas/vista', modo = ''] = process.argv.slice(2);
mkdirSync(resolve(out), { recursive: true });
const S = 'window.__mc.store.getState()';
const filas = [];
const ok = await run('medir-vista', file, { hash: '#go' }, async (t) => {
  const t0 = Date.now();
  await t.waitFor('!!window.__mc.gl && window.__mc.gl.info.render.frame > 2', 60000);
  filas.push({ lugar: 'arranque', ms: Date.now() - t0 });
  const LUGARES = [
    ['lobby', `${S}.goLobby()`, null],
    ['tegucigalpa', `${S}.travel('franciscomorazan')`, [-3, 78, 0]],
    ['olancho', `${S}.travel('olancho')`, null],
  ];
  for (const [nombre, accion, lugar] of LUGARES) {
    const a = Date.now();
    await t.ev(accion);
    await t.sleep(300);
    await t.waitFor(`!document.querySelector('[data-testid=scene-loading]') && !!window.__mc.gl`, 60000);
    const carga = Date.now() - a;
    await t.sleep(1500);
    if (lugar) await t.ev(`window.__mc.player.teleport(${lugar[0]}, 0.5, ${lugar[1]}, ${lugar[2]})`);
    if (modo) await t.ev(`${S}.setSettings({ camara: '${modo}' })`);
    await t.sleep(2500);
    const r = JSON.parse(
      await t.ev(
        `new Promise(res=>{const f=[];let p;const s=performance.now();function k(n){if(p!==undefined)f.push(n-p);p=n;if(n-s<3000)requestAnimationFrame(k);else{const o=[...f].sort((a,b)=>a-b);res(JSON.stringify({p50:+o[Math.floor(o.length*.5)].toFixed(1),p95:+o[Math.floor(o.length*.95)].toFixed(1),fps:Math.round(1000*f.length/f.reduce((a,b)=>a+b,0)),calls:window.__mc.gl.info.render.calls,tri:window.__mc.gl.info.render.triangles}))}}requestAnimationFrame(k)})`,
      ),
    );
    filas.push({ lugar: nombre, carga, ...r });
    await t.shot(resolve(out, `${nombre}.png`));
    await t.hold('w', 1200);
    await t.shot(resolve(out, `${nombre}-camina.png`));
  }
});
console.table(filas);
writeFileSync(resolve(out, 'medidas.json'), JSON.stringify(filas, null, 1));
process.exit(ok ? 0 : 1);
