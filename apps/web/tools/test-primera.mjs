// Primera persona: al caminar por el mapa y los departamentos la cámara va en los ojos del muñeco.
// Prueba: arranca en primera persona con la mira, la cámara a la altura de los ojos, W camina hacia donde se mira,
// arrastrar el mouse gira la mirada, el propio muñeco solo proyecta sombra (capa 1), V y el botón del HUD pasan a
// tercera persona y vuelven, y en un minijuego la cámara es la de siempre.
// Uso: node tools/test-primera.mjs <archivo.html> [carpeta de capturas]
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { run } from './harness.mjs';

const [file = 'apps/web/dist/mundo-catrucho-hd.html', outArg = 'capturas/primera'] = process.argv.slice(2);
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const S = 'window.__mc.store.getState()';
const P = 'window.__mc.player';
const C = 'window.__mc.camera';
const tecla = (k) =>
  `(dispatchEvent(new KeyboardEvent('keydown',{key:'${k}'})),dispatchEvent(new KeyboardEvent('keyup',{key:'${k}'})),1)`;
/** distancia de la cámara a los ojos del muñeco */
const aOjos = `Math.hypot(${C}.position.x-${P}.pos[0], ${C}.position.y-(${P}.pos[1]+1.62), ${C}.position.z-${P}.pos[2])`;

const ok = await run('primera', file, { hash: '#go', width: 1280, height: 720 }, async (t) => {
  await t.waitFor(`!!window.__mc.camera && ${S}.scene.kind === 'lobby'`, 30000, 'el mapa gigante');
  await t.waitFor(`${P}.primera`, 15000, 'primera persona por defecto');
  await t.waitFor(`${aOjos} < 0.3`, 15000, 'la cámara en los ojos');
  assert.ok(await t.exists('mira'), 'la mira en el centro');
  assert.ok(await t.exists('hud-btn-camara'), 'el botón de cámara en el HUD');
  assert.ok(await t.ev(`${C}.layers.isEnabled(0) && !${C}.layers.isEnabled(1)`), 'la cámara no dibuja la capa 1');
  const capas = `(()=>{const s=new Set();window.__mc.scene.getObjectByName('jugador').traverse(o=>{if(o.isMesh)s.add(o.layers.mask)});return [...s].join(',')})()`;
  await t.waitFor(`${capas} === '2'`, 5000, 'el muñeco propio solo en la capa 1');
  const sombraVe1 = await t.ev(
    `(()=>{let ok=false;window.__mc.scene.traverse(o=>{if(o.isDirectionalLight&&o.castShadow&&o.shadow.camera.layers.isEnabled(1))ok=true});return ok})()`,
  );
  assert.ok(sombraVe1, 'la sombra del sol dibuja la capa 1');
  await t.shot(`${out}/01-ojos.png`);

  // W camina hacia donde se mira: mirar a −X (yaw = π/2) y caminar
  await t.ev(`${P}.camYaw = Math.PI / 2`);
  await t.sleep(200);
  const x0 = await t.ev(`${P}.pos[0]`),
    z0 = await t.ev(`${P}.pos[2]`);
  await t.holdUntil(['w'], `${P}.pos[0] < ${x0} - 2`, 30000);
  const dz = Math.abs((await t.ev(`${P}.pos[2]`)) - z0);
  assert.ok(dz < 1, `camina derecho hacia donde mira (se desvió ${dz.toFixed(2)} m)`);
  assert.ok(
    Math.abs((await t.ev(`${P}.yaw`)) - (await t.ev(`${P}.camYaw`))) < 1e-6,
    'el muñeco mira hacia donde mira la cámara',
  );
  await t.waitFor(`${aOjos} < 0.3`, 10000, 'la cámara sigue en los ojos al caminar');

  // arrastrar el mouse gira la mirada (sin mouse capturado, como en táctil)
  const yaw0 = await t.ev(`${P}.camYaw`),
    pitch0 = await t.ev(`${P}.lookPitch`);
  await t.drag(640, 360, 840, 460);
  await t.waitFor(`${P}.camYaw < ${yaw0} - 0.2 && ${P}.lookPitch > ${pitch0} + 0.1`, 10000, 'girar con el mouse');

  // V: tercera persona (la cámara se aleja, el muñeco vuelve a la capa 0) y otra vez a los ojos
  await t.ev(tecla('v'));
  await t.waitFor(`!${P}.primera && ${S}.profile.settings.camara === 'tercera'`, 5000, 'V pasa a tercera');
  await t.waitFor(`${aOjos} > 2.5`, 10000, 'la cámara detrás del muñeco');
  assert.ok(!(await t.exists('mira')), 'sin mira en tercera persona');
  await t.waitFor(`${capas} === '1'`, 5000, 'el muñeco propio visible en tercera');
  await t.shot(`${out}/02-tercera.png`);
  await t.click('hud-btn-camara');
  await t.waitFor(`${P}.primera && ${aOjos} < 0.3`, 10000, 'el botón del HUD vuelve a los ojos');

  // la rueda hacia atrás sale de los ojos
  await t.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 360, deltaX: 0, deltaY: 100 });
  await t.waitFor(`!${P}.primera`, 5000, 'la rueda sale a tercera');
  await t.ev(`${S}.setSettings({ camara: 'primera' })`);

  // un departamento también va en primera persona
  await t.ev(`${S}.travel('olancho')`);
  await t.waitFor(`${S}.scene.kind === 'dept' && !document.querySelector('[data-testid=scene-loading]')`, 60000);
  await t.waitFor(`${P}.primera && ${aOjos} < 0.3`, 20000, 'primera persona en Olancho');
  await t.sleep(1500);
  await t.shot(`${out}/03-olancho.png`);

  // un minijuego con cámara fija, entrando desde los ojos: su cámara y el muñeco propio visible otra vez
  await t.ev(`${S}.startMinigame('atrapa')`);
  await t.waitFor(`${S}.scene.kind === 'minigame' && !!document.querySelector('[data-testid=mg-intro]')`, 60000);
  await t.waitFor(`!!${P}.fixedCam && ${capas} === '1'`, 10000, 'con cámara fija el muñeco vuelve a la capa 0');
  await t.ev(`${S}.exitMinigame()`);
  await t.waitFor(`${S}.scene.kind === 'dept' && ${P}.primera`, 60000, 'de vuelta en los ojos al salir');
  // un minijuego sin cámara fija usa la de atrás
  await t.ev(`${S}.startMinigame('futbol')`);
  await t.waitFor(`${S}.scene.kind === 'minigame' && !!document.querySelector('[data-testid=mg-intro]')`, 60000);
  await t.waitFor(`!${P}.primera`, 10000, 'el minijuego sale de primera persona');
  assert.ok(!(await t.exists('mira')), 'sin mira en el minijuego');
  assert.ok(!(await t.exists('hud-btn-camara')), 'sin botón de cámara en el minijuego');
  await t.shot(`${out}/04-minijuego.png`);
});
process.exit(ok ? 0 : 1);
