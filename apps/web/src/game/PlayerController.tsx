// Controlador del jugador: lee la entrada, mueve el cuerpo con la física, anima el avatar y lleva la cámara.
// Al caminar por el mapa y los departamentos la cámara va en los ojos (primera persona, con mouse capturado, balanceo
// al caminar, golpe al caer y campo de visión más abierto al correr); V, la rueda o el botón del HUD la pasan detrás
// del muñeco. También maneja vehículos (mototaxi, bus) y las cámaras fijas que piden algunos minijuegos.

import { useFrame, useThree } from '@react-three/fiber';
import { useRef, useState } from 'react';
import * as THREE from 'three';
import { audio } from '../core/audio';
import { cambiarCamara, input } from '../core/input';
import { nearest } from '../core/interact';
import { net } from '../core/net';
import { phys, stepBody } from '../core/phys';
import { player } from '../core/player';
import { isPaused, useGame } from '../core/store';
import type { Anim } from '../core/types';
import { art } from './kit/art';
import { useReacciones } from './reacciones';

const tmp = new THREE.Vector3(),
  look = new THREE.Vector3();
const MAX_DIST = 16;
/** primera persona: altura de los ojos sobre los pies, cuánto van adelante del centro del cuerpo y campo de visión */
const EYE = 1.62,
  EYE_FWD = 0.12,
  FOV_FP = 74,
  FOV_FP_RUN = 82;
/** capa en la que va el muñeco propio en primera persona: no la dibuja la cámara pero sí la sombra del sol */
const CAPA_SOLO_SOMBRA = 1;
const capaDe = (g: THREE.Object3D, capa: number) =>
  g.traverse((o) => {
    o.layers.set(capa);
  });
/** Vista desde arriba del mapa gigante: centro del mapa e inclinación (casi cenital, para que los rótulos se lean). */
const OVERVIEW = { x: -6, z: 20, pitch: 1.18, w: 350, d: 268 };
/** Distancia de cámara para que quepa todo el mapa (y cuál eje del mapa va a lo ancho de la pantalla). */
function overviewFit(cam: THREE.PerspectiveCamera) {
  const tv = Math.tan(THREE.MathUtils.degToRad(60) / 2),
    th = tv * cam.aspect,
    portrait = cam.aspect < 1;
  const across = portrait ? OVERVIEW.d : OVERVIEW.w,
    along = (portrait ? OVERVIEW.w : OVERVIEW.d) * Math.sin(OVERVIEW.pitch);
  return { dist: Math.max(across / 2 / th, along / 2 / tv), yaw: portrait ? -Math.PI / 2 : 0 };
}
const angLerp = (a: number, b: number, k: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;
const EMOTE_ANIM: Record<string, Anim> = {
  emote_saludar: 'wave',
  emote_punta: 'dance',
  emote_celebrar: 'celebrate',
  emote_aplaudir: 'clap',
  emote_gol: 'gol',
  emote_sique: 'dance2',
};
/** Lanza un emote del jugador (lo usa la rueda de emotes de la interfaz). */
export function playEmote(id: string) {
  if (!useGame.getState().useEmote(id)) return false;
  player.emote = { anim: EMOTE_ANIM[id] ?? 'dance', until: performance.now() + 4200 };
  net.sendEmote(id);
  return true;
}

export function PlayerController() {
  const group = useRef<THREE.Group>(null),
    veh = useRef<THREE.Group>(null);
  const avatar = useGame((s) => s.profile.avatar),
    name = useGame((s) => s.profile.name);
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const st = useRef({
    over: 0,
    coyote: 0,
    buffer: 0,
    stepT: 0,
    wasGround: true,
    libre: true,
    camPos: new THREE.Vector3(0, 6, 10),
    /** primera persona: 0..1 de la transición, alejar con la rueda, balanceo, golpe al caer, inclinación lateral */
    fpT: 0,
    fpOut: 0,
    fpIn: 0,
    bobPh: 0,
    bobAmp: 0,
    airT: 0,
    dip: 0,
    roll: 0,
    capa: 0,
  });
  useReacciones();
  const [vehicleKind, setVehicleKind] = useState('');
  const Vehicle = (art.props as any)[vehicleKind] as undefined | ((p: any) => any);

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05),
      s = st.current,
      b = player.body,
      now = performance.now(),
      paused = isPaused();
    const sens = useGame.getState().profile.settings,
      g = group.current;
    // --- cámara: giro con arrastre, zoom con rueda. En el lobby, alejar del todo lleva a la vista desde arriba.
    const gs = useGame.getState(),
      canOverview = gs.scene.kind === 'lobby' && !gs.mg && !player.fixedCam;
    if (player.overview && !canOverview) player.setOverview(false);
    const fpScene = (gs.scene.kind === 'lobby' || gs.scene.kind === 'dept') && !gs.mg;
    let fp =
      fpScene && sens.camara !== 'tercera' && !player.fixedCam && !player.overview && !player.vehicle && player.visible;
    // al entrar a los ojos se mira hacia donde apuntaba la cámara de atrás, unos grados más arriba (en el mapa, 0.26 →
    // −0.1: los rótulos de la terminal quedan debajo de los botones de arriba)
    if (fp && !player.primera) player.lookPitch = Math.max(-0.4, Math.min(0.4, player.camPitch - 0.36));
    if (fp) {
      // con el mouse capturado llegan píxeles crudos: más fino que el arrastre
      const k = (document.pointerLockElement ? 0.0026 : 0.005) * sens.sens;
      player.camYaw -= input.lookX * k;
      player.lookPitch = Math.max(
        -1.45,
        Math.min(1.45, player.lookPitch + input.lookY * k * 0.9 * (sens.invertY ? -1 : 1)),
      );
      input.lookX = input.lookY = 0;
      // alejar con la rueda (un paso) sale de los ojos y queda detrás del muñeco, a la distancia de antes; lo que
      // sobra del giro de rueda (o del pellizco) sigue alejando en el mismo cuadro, hasta la vista desde arriba
      // se acumula entre cuadros (un pellizco lento no manda zoom en todos) y se borra al cambiar de sentido
      s.fpOut = input.zoom < 0 ? 0 : s.fpOut + input.zoom;
      if (s.fpOut >= 0.9) {
        input.zoom = Math.max(0, s.fpOut - 1);
        s.fpOut = 0;
        player.camPitch = Math.max(0.1, player.lookPitch + 0.3);
        cambiarCamara('tercera');
        fp = false;
      } else input.zoom = 0;
    }
    player.setPrimera(fp);
    if ((!fp || paused) && document.pointerLockElement) document.exitPointerLock();
    if (!fp && !player.fixedCam) {
      if (player.overview) {
        if (input.zoom < 0) player.setOverview(false);
      } else {
        player.camYaw -= input.lookX * 0.005 * sens.sens;
        player.camPitch = Math.max(
          -0.15,
          Math.min(1.25, player.camPitch + input.lookY * 0.004 * sens.sens * (sens.invertY ? -1 : 1)),
        );
        // seguir alejando ya en el tope (un paso de rueda o un ratito de RB) pasa a la vista desde arriba
        const want = player.camDist + input.zoom * 0.8,
          enTope = player.camDist <= 3.51;
        if (input.zoom < 0 || !canOverview) s.over = 0;
        else if (want > MAX_DIST) s.over += (want - MAX_DIST) / 0.8;
        if (canOverview && s.over >= 0.9) {
          s.over = 0;
          player.setOverview(true);
        }
        player.camDist = Math.max(3.5, Math.min(MAX_DIST, want));
        // acercar del todo (un paso más en el tope) entra a los ojos
        s.fpIn = !fpScene || input.zoom > 0 || !enTope || player.vehicle ? 0 : s.fpIn - input.zoom;
        if (s.fpIn >= 0.9) {
          s.fpIn = 0;
          cambiarCamara('primera');
        }
      }
    }
    input.lookX = input.lookY = input.zoom = 0;
    // la animación va con el tiempo real (no con el dt recortado de la física) para que no se arrastre en equipos lentos
    const camDt = Math.min(rawDt, 0.25);
    player.overviewT = player.overview
      ? Math.min(1, player.overviewT + camDt * 1.4)
      : Math.max(0, player.overviewT - camDt * 1.8);

    if (!paused) {
      const v = player.vehicle;
      if (v) {
        // --- vehículo: W/S acelera y frena, A/D gira
        const acc = -input.mz,
          steer = -input.mx;
        v.speed += acc * 16 * dt;
        v.speed *= 1 - Math.min(1, dt * (acc === 0 ? 1.6 : 0.5));
        v.speed = Math.max(-v.maxSpeed * 0.4, Math.min(v.maxSpeed, v.speed));
        player.yaw += steer * dt * 1.9 * Math.max(-1, Math.min(1, v.speed / 4));
        b.vel[0] = -Math.sin(player.yaw) * v.speed;
        b.vel[2] = -Math.cos(player.yaw) * v.speed;
        const px = b.pos[0],
          pz = b.pos[2];
        stepBody(b, dt);
        if (Math.hypot(b.pos[0] - px, b.pos[2] - pz) < Math.abs(v.speed) * dt * 0.5) v.speed *= 0.5; // chocó
        player.camYaw += (player.yaw - player.camYaw) * Math.min(1, dt * 2.5);
        player.state.anim = 'drive';
        player.state.speed = 0;
        if (input.take('use')) {
          const exit = v.onExit;
          player.vehicle = null;
          b.radius = 0.42;
          b.pos[0] += Math.cos(player.yaw) * 1.8;
          b.pos[2] -= Math.sin(player.yaw) * 1.8;
          exit?.();
        }
        input.take('jump');
      } else {
        // --- a pie
        const ctl = player.control;
        let mx = ctl ? input.mx : 0,
          mz = ctl ? input.mz : 0;
        const len = Math.hypot(mx, mz);
        if (len > 1) {
          mx /= len;
          mz /= len;
        }
        const run = input.run || len > 0.92,
          speed = (run ? player.sprint : player.walk) * player.speedMul;
        const cy = Math.cos(player.camYaw),
          sy = Math.sin(player.camYaw);
        const wx = mx * cy + mz * sy,
          wz = -mx * sy + mz * cy;
        const k = Math.min(1, dt * (b.grounded ? 14 : 5));
        b.vel[0] += (wx * speed - b.vel[0]) * k;
        b.vel[2] += (wz * speed - b.vel[2]) * k;
        if (fp) player.yaw = player.camYaw;
        else if (len > 0.05) {
          const target = Math.atan2(-wx, -wz);
          let d = target - player.yaw;
          d = Math.atan2(Math.sin(d), Math.cos(d));
          player.yaw += d * Math.min(1, dt * 12);
        }
        s.coyote = b.grounded ? 0.12 : s.coyote - dt;
        if (ctl && input.take('jump')) s.buffer = 0.14;
        else s.buffer -= dt;
        if (!ctl) input.pressed.delete('jump');
        if (s.buffer > 0 && s.coyote > 0) {
          b.vel[1] = player.jumpV * player.jumpMul;
          b.grounded = false;
          s.coyote = 0;
          s.buffer = 0;
          audio.sfx('jump');
          if (player.emote) player.emote = null;
        }
        const x0 = b.pos[0],
          z0 = b.pos[2],
          quiere = Math.hypot(b.vel[0], b.vel[2]) * dt;
        stepBody(b, dt);
        // MC-58: corriendo de frente contra una pared, el muñeco se da el golpe (solo la animación; la física igual)
        if (ctl && b.grounded && !b.on?.vel && quiere > 6.4 * dt) {
          const avanzo = Math.hypot(b.pos[0] - x0, b.pos[2] - z0);
          if (avanzo < quiere * 0.2) {
            if (s.libre && !player.override) player.play('choque', 0.75);
            s.libre = false;
          } else if (avanzo > quiere * 0.6) s.libre = true;
        }
        if (b.grounded && !s.wasGround) {
          audio.sfx('land');
          s.dip = -Math.min(0.28, 0.04 + s.airT * 0.32);
        }
        s.airT = b.grounded ? 0 : s.airT + dt;
        s.wasGround = b.grounded;
        if (b.pos[1] < phys.killY) player.respawn();
        // --- animación
        const hs = Math.hypot(b.vel[0], b.vel[2]);
        let anim: Anim = !b.grounded ? (b.vel[1] > 0 ? 'jump' : 'fall') : hs > 6.4 ? 'run' : hs > 0.6 ? 'walk' : 'idle';
        if (player.emote) {
          if (anim !== 'idle' || now > player.emote.until) player.emote = null;
          else anim = player.emote.anim;
        }
        if (player.override) {
          if (now > player.override.until) player.override = null;
          else anim = player.override.anim;
        }
        player.state.anim = anim;
        player.state.speed = hs;
        // en primera persona los pasos suenan con el balanceo de la cámara (abajo), uno por pisada
        if (b.grounded && hs > 1 && !fp) {
          s.stepT -= dt * hs;
          if (s.stepT <= 0) {
            s.stepT = 2.4;
            audio.sfx('step');
          }
        }
        // --- interacción cercana
        const near = ctl
          ? nearest(b.pos[0], b.pos[1], b.pos[2], fp ? [-Math.sin(player.camYaw), -Math.cos(player.camYaw)] : undefined)
          : null;
        useGame.getState().setPrompt(near ? { label: near.label, icon: near.icon } : null);
        if (near && input.take('use')) {
          audio.sfx('click');
          near.onUse();
        }
      }
    }
    // --- colocar modelo
    if (g) {
      g.position.set(b.pos[0], b.pos[1], b.pos[2]);
      g.rotation.y = player.yaw + Math.PI;
      g.visible = player.visible;
    }
    const vk = player.vehicle?.kind ?? '';
    if (vk !== vehicleKind) setVehicleKind(vk);
    // --- cámara
    const fc = player.fixedCam;
    if (fc) {
      // la cámara fija salta de una: sin mezcla con los ojos (y el muñeco vuelve a verse)
      s.fpT = 0;
      tmp.set(fc.pos[0], fc.pos[1], fc.pos[2]);
      s.camPos.lerp(tmp, Math.min(1, dt * 5));
      camera.position.copy(s.camPos);
      look.set(fc.target[0], fc.target[1], fc.target[2]);
      camera.lookAt(look);
      const fov = fc.fov ?? 60;
      if (Math.abs(camera.fov - fov) > 0.1) {
        camera.fov += (fov - camera.fov) * Math.min(1, dt * 5);
        camera.updateProjectionMatrix();
      }
    } else {
      // e: 0 = detrás del muñeco, 1 = vista desde arriba; se interpolan centro, distancia, inclinación y giro
      const e = player.overviewT * player.overviewT * (3 - 2 * player.overviewT),
        fit = e > 0 ? overviewFit(camera) : null,
        near = player.camDist * (player.vehicle ? 1.35 : 1);
      const dist = fit ? Math.exp(THREE.MathUtils.lerp(Math.log(near), Math.log(fit.dist), e)) : near,
        pitch = fit ? THREE.MathUtils.lerp(player.camPitch, OVERVIEW.pitch, e) : player.camPitch,
        yaw = fit ? angLerp(player.camYaw, fit.yaw, e) : player.camYaw,
        cp = Math.cos(pitch),
        sp = Math.sin(pitch);
      const tx = THREE.MathUtils.lerp(b.pos[0], OVERVIEW.x, e),
        ty = THREE.MathUtils.lerp(b.pos[1] + 1.5, 0, e),
        tz = THREE.MathUtils.lerp(b.pos[2], OVERVIEW.z, e);
      tmp.set(
        tx + Math.sin(yaw) * cp * dist,
        Math.max(phys.ground(tx, tz) + 0.4, ty + sp * dist),
        tz + Math.cos(yaw) * cp * dist,
      );
      if (e > 0) s.camPos.copy(tmp);
      else s.camPos.lerp(tmp, Math.min(1, dt * 12));
      look.set(tx, ty, tz);
      // --- primera persona: ojos con balanceo de pasos, golpe al caer e inclinación al ir de lado; se mezcla con la
      // cámara de atrás durante la transición (fpT)
      s.fpT = fp ? Math.min(1, s.fpT + camDt * 5) : Math.max(0, s.fpT - camDt * 5);
      let fov = 60;
      if (s.fpT > 0) {
        const f = s.fpT * s.fpT * (3 - 2 * s.fpT),
          hs = Math.hypot(b.vel[0], b.vel[2]),
          moving = b.grounded && hs > 0.5 && !paused;
        s.bobAmp += ((moving ? Math.min(1, hs / player.sprint) : 0) - s.bobAmp) * Math.min(1, camDt * 8);
        if (moving) {
          const antes = Math.floor(s.bobPh / Math.PI + 0.5);
          s.bobPh += camDt * hs * (Math.PI / 0.95);
          // cada medio ciclo del balanceo es una pisada: suena justo cuando la cámara toca abajo
          if (Math.floor(s.bobPh / Math.PI + 0.5) !== antes && s.fpT > 0.5) audio.sfx('step');
        }
        s.dip *= 1 - Math.min(1, camDt * 7);
        const yw = player.camYaw,
          rx = Math.cos(yw),
          rz = -Math.sin(yw),
          fx = -Math.sin(yw),
          fz = -Math.cos(yw);
        const side = b.vel[0] * rx + b.vel[2] * rz;
        s.roll += (-side * 0.0045 + Math.sin(s.bobPh) * 0.006 * s.bobAmp - s.roll) * Math.min(1, camDt * 8);
        // quieto, la respiración mueve apenas la cabeza (unos milímetros, un ciclo cada ~4 s)
        const resp = Math.sin(now * 0.0016) * 0.007 * (1 - s.bobAmp);
        const lat = Math.sin(s.bobPh) * 0.035 * s.bobAmp,
          up = (Math.cos(2 * s.bobPh) - 1) * 0.03 * s.bobAmp + s.dip + resp;
        const ex = b.pos[0] + fx * EYE_FWD + rx * lat,
          ey = b.pos[1] + EYE + up,
          ez = b.pos[2] + fz * EYE_FWD + rz * lat;
        const cp = Math.cos(player.lookPitch),
          sp = Math.sin(player.lookPitch);
        tmp.set(ex, ey, ez);
        camera.position.lerpVectors(s.camPos, tmp, f);
        look.lerp(tmp.set(ex + fx * cp * 8, ey - sp * 8, ez + fz * cp * 8), f);
        camera.lookAt(look);
        camera.rotateZ(s.roll * f);
        fov = THREE.MathUtils.lerp(60, hs > 6.4 && b.grounded ? FOV_FP_RUN : FOV_FP, f);
      } else {
        camera.position.copy(s.camPos);
        camera.lookAt(look);
      }
      if (Math.abs(camera.fov - fov) > 0.1) {
        camera.fov += (fov - camera.fov) * Math.min(1, camDt * 6);
        camera.updateProjectionMatrix();
      }
    }
    // el muñeco propio no se ve desde los ojos, pero su sombra sí (la luz del sol también dibuja la capa 1). Sigue
    // oculto mientras la cámara sale de la cabeza; la cámara fija pone fpT en 0. En primera persona se aplica cada
    // cuadro: cambiar de ropa rearma las mallas del muñeco en la capa 0.
    const capa = s.fpT > 0.6 ? CAPA_SOLO_SOMBRA : 0;
    if (g && (capa !== s.capa || capa)) {
      s.capa = capa;
      capaDe(g, capa);
    }
  }, -10);

  return (
    <group ref={group} name="jugador">
      <group ref={veh} rotation-y={Math.PI}>
        {Vehicle && <Vehicle pos={[0, 0, 0]} solid={false} />}
      </group>
      <group position={[0, vehicleKind ? 0.55 : 0, 0]}>
        <art.Avatar config={avatar} state={player.state} name={name} />
      </group>
    </group>
  );
}

/** Sube al jugador a un vehículo. `kind` es una pieza de utilería del arte: 'Mototaxi', 'Bus', 'Car'. */
export function enterVehicle(kind: 'Mototaxi' | 'Bus' | 'Car', onExit?: () => void) {
  player.vehicle = { kind, speed: 0, maxSpeed: kind === 'Bus' ? 13 : 16, radius: 1.3, onExit };
  player.body.radius = 1.3;
  player.emote = null;
  useGame.getState().setPrompt({ label: 'Bajarse', icon: '🚪' });
}
