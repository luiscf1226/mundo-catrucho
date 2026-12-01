// Puntos de interacción: el más cercano dentro de su radio muestra "E · etiqueta" y se activa con E o el botón táctil.
export interface Interaction {
  x: number;
  y: number;
  z: number;
  radius: number;
  label: string;
  icon?: string;
  onUse: () => void;
  enabled?: () => boolean;
}
export const interactions = new Set<Interaction>();
/** El punto activo más cercano. Con `mira` (dirección horizontal unitaria hacia donde se mira, en primera persona)
 *  gana el que está más de frente aunque otro quede un poco más cerca: el de atrás cuenta como 1,8 veces más lejos. */
export function nearest(px: number, py: number, pz: number, mira?: [number, number]): Interaction | null {
  let best: Interaction | null = null,
    bd = Infinity;
  for (const i of interactions) {
    if (i.enabled && !i.enabled()) continue;
    const d = Math.hypot(i.x - px, i.z - pz);
    if (d > i.radius || Math.abs(i.y - py) > 3.5) continue;
    const frente = mira && d > 0.01 ? ((i.x - px) * mira[0] + (i.z - pz) * mira[1]) / d : 1,
      v = d * (1 + (1 - frente) * 0.4);
    if (v < bd) {
      bd = v;
      best = i;
    }
  }
  return best;
}
