// Mundo de MONICRAFT: 1000 x 1000 columnas y 40 capas.
//
// El terreno no se guarda: se calcula a partir de una semilla con ruido
// hecho solo con operaciones aritméticas exactas (sumas, productos, Math.imul,
// Math.floor), que dan el mismo resultado en todos los navegadores. Así todos
// los jugadores ven el mismo mundo y solo hay que guardar / enviar por red los
// cambios que hacen los jugadores.
//
// El mundo se divide en trozos de 16 x 16 columnas que se crean cuando hacen
// falta y se olvidan cuando quedan lejos.
import * as THREE from 'three';

export const LADO = 1000;        // bloques por lado
export const ALTO = 40;          // capas: y = 0 .. 39
export const CH = 16;            // lado de un trozo
export const NIVEL_MAR = 14;     // el agua llena hasta y = 13 (su superficie queda en 14)

// Tipos de bloque (el número es lo que se guarda y se envía)
export const AIRE = 0, HIERBA = 1, TIERRA = 2, PIEDRA = 3, MADERA = 4, HOJAS = 5,
  ARENA = 6, CACTUS = 7, LADRILLO = 8, LECHO = 9, AGUA = 10;
export const NOMBRE = ['aire', 'hierba', 'tierra', 'piedra', 'madera', 'hojas',
  'arena', 'cactus', 'ladrillo', 'roca del fondo', 'agua'];
export const COLOCABLES = [HIERBA, TIERRA, PIEDRA, MADERA, HOJAS, ARENA, CACTUS, LADRILLO];
export const esSolido = id => id !== AIRE && id !== AGUA;
export const esColocable = id => COLOCABLES.includes(id);

// ---------------------------------------------------------------- Ruido
function azar2(x, z, s) {
  // Número pseudoaleatorio en [0, 1) para una casilla (x, z) y una semilla
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(s | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function ruido(x, z, escala, s) {
  // Ruido de valores suavizado (solo aritmética exacta)
  const fx = x / escala, fz = z / escala;
  const x0 = Math.floor(fx), z0 = Math.floor(fz);
  const tx = fx - x0, tz = fz - z0;
  const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
  const a = azar2(x0, z0, s), b = azar2(x0 + 1, z0, s);
  const c = azar2(x0, z0 + 1, s), d = azar2(x0 + 1, z0 + 1, s);
  const arriba = a + (b - a) * sx, abajo = c + (d - c) * sx;
  return arriba + (abajo - arriba) * sz;
}

function fbm(x, z, escala, octavas, s) {
  let total = 0, peso = 1, suma = 0;
  for (let i = 0; i < octavas; i++) {
    total += ruido(x, z, escala, s + i * 101) * peso;
    suma += peso;
    peso *= 0.5;
    escala *= 0.5;
  }
  return total / suma;
}

const suave = (a, b, v) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export const DESIERTO = 0, BOSQUE = 1, PRADERA = 2;
const CUMBRE = 28;                  // desde esta altura, piedra desnuda
export const NOMBRE_BIOMA = ['desierto', 'bosque', 'pradera'];

/** Altura (número de capas sólidas) y bioma de una columna. */
export function columna(x, z, semilla) {
  const calor = fbm(x, z, 420, 3, semilla + 11);
  const humedad = fbm(x, z, 330, 3, semilla + 23);
  const pesoDesierto = suave(0.535, 0.585, calor);
  const pesoBosque = suave(0.49, 0.55, humedad) * (1 - pesoDesierto);
  const pesoPradera = 1 - pesoDesierto - pesoBosque;
  const relieve = pesoDesierto * 4 + pesoBosque * 9 + pesoPradera * 3.5;

  const continente = fbm(x, z, 260, 4, semilla);
  const detalle = fbm(x, z, 44, 3, semilla + 5);
  const monte = Math.max(0, continente - 0.67) * 70;
  let h = 8 + (continente - 0.28) / 0.44 * 19 + (detalle - 0.5) * 2 * relieve + monte;
  if (h > 24) h = 24 + (h - 24) * 0.6;       // las cumbres crecen más despacio
  h = Math.max(2, Math.min(ALTO - 6, Math.floor(h)));

  let bioma = PRADERA;
  if (pesoDesierto > 0.5) bioma = DESIERTO;
  else if (pesoBosque > pesoPradera) bioma = BOSQUE;
  return { h, bioma };
}

/** Bloque de terreno (sin árboles) en la capa y de una columna de altura h. */
function bloqueTerreno(y, h, bioma) {
  if (y === 0) return LECHO;
  if (y < h) {
    const profundidad = h - 1 - y;          // 0 = la superficie
    if (h >= CUMBRE) return PIEDRA;         // cumbres de montaña
    const playa = h <= NIVEL_MAR + 1;
    if (bioma === DESIERTO || playa) return profundidad < 3 ? ARENA : PIEDRA;
    if (profundidad === 0) return HIERBA;
    return profundidad < 4 ? TIERRA : PIEDRA;
  }
  return y < NIVEL_MAR ? AGUA : AIRE;
}

/** ¿Hay árbol o cactus en esta columna? Devuelve su descripción o null. */
function vegetacion(x, z, semilla) {
  const r = azar2(x, z, semilla + 99);
  if (r > 0.07) return null;                // descarte rápido
  const { h, bioma } = columna(x, z, semilla);
  if (h <= NIVEL_MAR + 1 || h >= CUMBRE) return null;   // ni en la playa ni en cumbres
  if (bioma === BOSQUE && r < 0.055) {
    return { tipo: 'arbol', h, alto: 4 + Math.floor(azar2(x, z, semilla + 7) * 3) };
  }
  if (bioma === PRADERA && r < 0.005) {
    return { tipo: 'arbol', h, alto: 4 + Math.floor(azar2(x, z, semilla + 7) * 2) };
  }
  if (bioma === DESIERTO && r < 0.006) {
    return { tipo: 'cactus', h, alto: 1 + Math.floor(azar2(x, z, semilla + 7) * 3) };
  }
  return null;
}

// ---------------------------------------------------------------- Mundo
const indice = (lx, y, lz) => (y * CH + lz) * CH + lx;

export class Mundo {
  constructor() {
    this.semilla = 1;
    this.trozos = new Map();         // "cx,cz" -> Uint8Array(CH*CH*ALTO)
    this.cambios = new Map();        // "x,y,z" -> tipo (lo que han cambiado los jugadores)
    this.cambiosPorTrozo = new Map(); // "cx,cz" -> Set de claves de cambios
    this.sucios = new Set();         // trozos cuya malla hay que rehacer
  }

  /** Empieza un mundo con esta semilla y, opcionalmente, una lista de cambios. */
  reiniciar(semilla, cambios = []) {
    this.semilla = semilla | 0;
    this.trozos.clear();
    this.cambios.clear();
    this.cambiosPorTrozo.clear();
    this.sucios.clear();
    for (const c of cambios) {
      if (!Array.isArray(c) || c.length !== 4) continue;
      const [x, y, z, id] = c.map(Number);
      if (this.dentro(x, y, z) && Number.isInteger(id) && id >= 0 && id <= AGUA) this._anotar(x, y, z, id);
    }
  }

  /** Cambios como lista compacta [[x, y, z, tipo], ...] para guardar o enviar. */
  listaCambios() {
    const lista = [];
    for (const [k, id] of this.cambios) lista.push([...k.split(',').map(Number), id]);
    return lista;
  }

  dentro(x, y, z) {
    return Number.isInteger(x) && Number.isInteger(y) && Number.isInteger(z)
      && x >= 0 && x < LADO && z >= 0 && z < LADO && y >= 0 && y < ALTO;
  }

  trozo(cx, cz) {
    const k = cx + ',' + cz;
    let datos = this.trozos.get(k);
    if (!datos) {
      datos = this._generar(cx, cz);
      this.trozos.set(k, datos);
    }
    return datos;
  }

  get(x, y, z) {
    if (y < 0) return LECHO;                 // por debajo del fondo, nada que atravesar
    if (y >= ALTO || x < 0 || z < 0 || x >= LADO || z >= LADO) return AIRE;
    const cx = Math.floor(x / CH), cz = Math.floor(z / CH);
    return this.trozo(cx, cz)[indice(x - cx * CH, y, z - cz * CH)];
  }

  /** Cambia un bloque (lo hace un jugador). */
  set(x, y, z, id) {
    if (!this.dentro(x, y, z)) return false;
    this._anotar(x, y, z, id);
    const cx = Math.floor(x / CH), cz = Math.floor(z / CH);
    const k = cx + ',' + cz;
    const datos = this.trozos.get(k);
    if (datos) datos[indice(x - cx * CH, y, z - cz * CH)] = id;
    // Rehacer este trozo y los vecinos si el bloque está en el borde
    this.sucios.add(k);
    const lx = x - cx * CH, lz = z - cz * CH;
    if (lx === 0) this.sucios.add((cx - 1) + ',' + cz);
    if (lx === CH - 1) this.sucios.add((cx + 1) + ',' + cz);
    if (lz === 0) this.sucios.add(cx + ',' + (cz - 1));
    if (lz === CH - 1) this.sucios.add(cx + ',' + (cz + 1));
    return true;
  }

  _anotar(x, y, z, id) {
    const k = x + ',' + y + ',' + z;
    this.cambios.set(k, id);
    const kt = Math.floor(x / CH) + ',' + Math.floor(z / CH);
    if (!this.cambiosPorTrozo.has(kt)) this.cambiosPorTrozo.set(kt, new Set());
    this.cambiosPorTrozo.get(kt).add(k);
  }

  /** Olvida los trozos lejanos (se pueden volver a calcular). */
  olvidarLejos(cx, cz, radio) {
    for (const k of this.trozos.keys()) {
      const [x, z] = k.split(',').map(Number);
      if (Math.abs(x - cx) > radio || Math.abs(z - cz) > radio) this.trozos.delete(k);
    }
  }

  _generar(cx, cz) {
    const datos = new Uint8Array(CH * CH * ALTO);
    const x0 = cx * CH, z0 = cz * CH;
    const s = this.semilla;
    // Terreno, agua y fondo
    for (let lz = 0; lz < CH; lz++) {
      for (let lx = 0; lx < CH; lx++) {
        const x = x0 + lx, z = z0 + lz;
        if (x < 0 || z < 0 || x >= LADO || z >= LADO) continue;     // fuera del mundo: aire
        const { h, bioma } = columna(x, z, s);
        for (let y = 0; y < ALTO; y++) {
          const id = bloqueTerreno(y, h, bioma);
          if (id) datos[indice(lx, y, lz)] = id;
          else if (y >= NIVEL_MAR) break;      // por encima solo hay aire
        }
      }
    }
    // Árboles y cactus (también los de columnas vecinas cuyas copas entran aquí)
    const poner = (x, y, z, id, soloSiVacio) => {
      const lx = x - x0, lz = z - z0;
      if (lx < 0 || lz < 0 || lx >= CH || lz >= CH || y < 0 || y >= ALTO) return;
      if (x < 0 || z < 0 || x >= LADO || z >= LADO) return;
      const i = indice(lx, y, lz);
      if (soloSiVacio && datos[i] !== AIRE) return;
      datos[i] = id;
    };
    for (let z = z0 - 2; z < z0 + CH + 2; z++) {
      for (let x = x0 - 2; x < x0 + CH + 2; x++) {
        if (x < 0 || z < 0 || x >= LADO || z >= LADO) continue;
        const v = vegetacion(x, z, s);
        if (!v) continue;
        if (v.tipo === 'cactus') {
          for (let y = v.h; y < v.h + v.alto; y++) poner(x, y, z, CACTUS, false);
          continue;
        }
        const cima = v.h + v.alto;          // primera capa por encima del tronco
        for (let y = cima - 2; y <= cima + 1; y++) {
          const radio = y >= cima ? 1 : 2;
          for (let dz = -radio; dz <= radio; dz++) {
            for (let dx = -radio; dx <= radio; dx++) {
              const esquina = Math.abs(dx) === radio && Math.abs(dz) === radio;
              if (esquina && (radio === 2 || y === cima + 1)) continue;
              poner(x + dx, y, z + dz, HOJAS, true);
            }
          }
        }
        for (let y = v.h; y < cima; y++) poner(x, y, z, MADERA, false);
      }
    }
    // Lo que han cambiado los jugadores
    const propios = this.cambiosPorTrozo.get(cx + ',' + cz);
    if (propios) {
      for (const k of propios) {
        const [x, y, z] = k.split(',').map(Number);
        datos[indice(x - x0, y, z - z0)] = this.cambios.get(k);
      }
    }
    return datos;
  }

  /** Columna con tierra firme más cercana a (x, z), para aparecer. */
  buscarTierra(x0, z0) {
    for (let r = 0; r < 300; r += 2) {
      for (let i = -r; i <= r; i += 2) {
        for (const [x, z] of [[x0 + i, z0 - r], [x0 + i, z0 + r], [x0 - r, z0 + i], [x0 + r, z0 + i]]) {
          if (x < 0 || z < 0 || x >= LADO || z >= LADO) continue;
          const { h } = columna(x, z, this.semilla);
          if (h > NIVEL_MAR + 1 && h < 24 && this.superficie(x, z) === h) return [x, z];   // ni árbol encima
        }
      }
    }
    return [x0, z0];
  }

  /** Capa sobre la que se puede estar de pie en la columna (x, z). */
  superficie(x, z) {
    for (let y = ALTO - 1; y >= 0; y--) if (esSolido(this.get(x, y, z))) return y + 1;
    return 1;
  }
}

// ------------------------------------------------------------- Texturas
// Atlas con todas las caras en fila, cada una de 16x16 píxeles.
const T = {
  hierbaArriba: 0, hierbaLado: 1, tierra: 2, piedra: 3, maderaLado: 4, maderaAnillos: 5,
  hojas: 6, arena: 7, cactusLado: 8, cactusArriba: 9, ladrillo: 10, lecho: 11, agua: 12,
};
const NUM_TEXTURAS = 13;
// [arriba, lados, abajo] para cada tipo
const CARAS = {
  [HIERBA]: [T.hierbaArriba, T.hierbaLado, T.tierra],
  [TIERRA]: [T.tierra, T.tierra, T.tierra],
  [PIEDRA]: [T.piedra, T.piedra, T.piedra],
  [MADERA]: [T.maderaAnillos, T.maderaLado, T.maderaAnillos],
  [HOJAS]: [T.hojas, T.hojas, T.hojas],
  [ARENA]: [T.arena, T.arena, T.arena],
  [CACTUS]: [T.cactusArriba, T.cactusLado, T.cactusArriba],
  [LADRILLO]: [T.ladrillo, T.ladrillo, T.ladrillo],
  [LECHO]: [T.lecho, T.lecho, T.lecho],
  [AGUA]: [T.agua, T.agua, T.agua],
};

function crearAtlas() {
  const c = document.createElement('canvas');
  c.width = 16 * NUM_TEXTURAS;
  c.height = 16;
  const g = c.getContext('2d');
  let semilla = 12345;
  const azar = () => ((semilla = (semilla * 1103515245 + 12345) % 2147483648) / 2147483648);
  const color = (hex, f) => {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.min(255, ((n >> 16) & 255) * f), v = Math.min(255, ((n >> 8) & 255) * f), a = Math.min(255, (n & 255) * f);
    return `rgb(${r | 0},${v | 0},${a | 0})`;
  };
  const pintar = (t, fn) => {
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const [hex, f] = fn(x, y);
        g.fillStyle = color(hex, f);
        g.fillRect(t * 16 + x, y, 1, 1);
      }
    }
  };
  const ruidoso = (hex, a = 0.9, b = 0.14) => () => [hex, a + azar() * b];
  pintar(T.hierbaArriba, ruidoso('#5fbf4a', 0.85, 0.22));
  const bordeHierba = Array.from({ length: 16 }, () => 3 + Math.floor(azar() * 3));
  pintar(T.hierbaLado, (x, y) => (y < bordeHierba[x] ? ['#5fbf4a', 0.85 + azar() * 0.2] : ['#8b5a2b', 0.88 + azar() * 0.16]));
  pintar(T.tierra, ruidoso('#8b5a2b', 0.86, 0.18));
  pintar(T.piedra, ruidoso('#8f8f99', 0.82, 0.24));
  pintar(T.maderaLado, x => ['#8a5a30', (x % 4 === 0 ? 0.78 : 0.95) + azar() * 0.1]);
  pintar(T.maderaAnillos, (x, y) => {
    const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
    return ['#c8955c', (Math.floor(d) % 3 === 0 ? 0.8 : 1) + azar() * 0.06];
  });
  pintar(T.hojas, () => ['#3f8f35', azar() < 0.15 ? 0.6 : 0.85 + azar() * 0.25]);
  pintar(T.arena, ruidoso('#f0d98c', 0.9, 0.12));
  pintar(T.cactusLado, x => ['#4f9a3a', (x % 5 === 2 ? 0.7 : 0.95) + azar() * 0.1]);
  pintar(T.cactusArriba, (x, y) => ['#5aad44', (x === 0 || y === 0 || x === 15 || y === 15 ? 0.7 : 1) + azar() * 0.08]);
  pintar(T.ladrillo, (x, y) => {
    const desplazamiento = Math.floor(y / 4) % 2 ? 4 : 0;
    const mortero = y % 4 === 3 || (x + desplazamiento) % 8 === 7;
    return mortero ? ['#d9cfc0', 0.95 + azar() * 0.05] : ['#c0503c', 0.88 + azar() * 0.14];
  });
  pintar(T.lecho, () => ['#55555c', 0.45 + azar() * 0.7]);
  pintar(T.agua, () => ['#3a7bd5', 0.92 + azar() * 0.1]);
  // Borde algo más oscuro en los bloques "de construcción", como en los bloques de antes
  const textura = new THREE.CanvasTexture(c);
  textura.magFilter = THREE.NearestFilter;
  textura.minFilter = THREE.NearestFilter;
  textura.generateMipmaps = false;
  textura.colorSpace = THREE.SRGBColorSpace;
  return { textura, lienzo: c };
}

let atlas = null;
export function obtenerAtlas() {
  if (!atlas) atlas = crearAtlas();
  return atlas;
}

/** Imagen (data URL) de la cara lateral de un tipo, para la barra de bloques. */
export function icono(id) {
  const { lienzo } = obtenerAtlas();
  const c = document.createElement('canvas');
  c.width = c.height = 16;
  c.getContext('2d').drawImage(lienzo, CARAS[id][1] * 16, 0, 16, 16, 0, 0, 16, 16);
  return c.toDataURL();
}

// --------------------------------------------------------------- Mallas
// Para cada dirección: vecino, 4 esquinas de la cara, sombra y qué cara usar
const DIRECCIONES = [
  { d: [0, 1, 0], esquinas: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], luz: 1.0, cara: 0 },
  { d: [0, -1, 0], esquinas: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], luz: 0.55, cara: 2 },
  { d: [1, 0, 0], esquinas: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]], luz: 0.8, cara: 1 },
  { d: [-1, 0, 0], esquinas: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], luz: 0.8, cara: 1 },
  { d: [0, 0, 1], esquinas: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], luz: 0.68, cara: 1 },
  { d: [0, 0, -1], esquinas: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]], luz: 0.68, cara: 1 },
];
const UV_ESQUINAS = [[0, 0], [1, 0], [1, 1], [0, 1]];

class Acumulador {
  constructor() { this.pos = []; this.uv = []; this.color = []; this.indices = []; }
  cara(x, y, z, dir, textura, alturaArriba) {
    const base = this.pos.length / 3;
    const u0 = (textura * 16 + 0.02) / (16 * NUM_TEXTURAS), u1 = (textura * 16 + 15.98) / (16 * NUM_TEXTURAS);
    for (let i = 0; i < 4; i++) {
      const e = dir.esquinas[i];
      this.pos.push(x + e[0], y + (e[1] === 1 ? alturaArriba : 0), z + e[2]);
      this.uv.push(UV_ESQUINAS[i][0] ? u1 : u0, UV_ESQUINAS[i][1] ? 0.998 : 0.002);
      this.color.push(dir.luz, dir.luz, dir.luz);
    }
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  geometria() {
    if (!this.indices.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    g.setIndex(this.indices);
    g.computeBoundingSphere();
    return g;
  }
}

/** Geometrías (sólidos y agua) del trozo (cx, cz). Solo caras que se ven. */
export function construirTrozo(mundo, cx, cz) {
  const datos = mundo.trozo(cx, cz);
  const solidos = new Acumulador(), agua = new Acumulador();
  const x0 = cx * CH, z0 = cz * CH;
  for (let y = 0; y < ALTO; y++) {
    for (let lz = 0; lz < CH; lz++) {
      for (let lx = 0; lx < CH; lx++) {
        const id = datos[indice(lx, y, lz)];
        if (id === AIRE) continue;
        const x = x0 + lx, z = z0 + lz;
        for (const dir of DIRECCIONES) {
          const nx = lx + dir.d[0], ny = y + dir.d[1], nz = lz + dir.d[2];
          let vecino;
          if (ny < 0) vecino = LECHO;
          else if (ny >= ALTO) vecino = AIRE;
          else if (nx >= 0 && nx < CH && nz >= 0 && nz < CH) vecino = datos[indice(nx, ny, nz)];
          else vecino = mundo.get(x + dir.d[0], ny, z + dir.d[2]);
          if (id === AGUA) {
            // Solo la superficie y los bordes del agua que dan al aire
            if (vecino === AIRE && dir.d[1] !== -1) {
              // Solo la capa de arriba queda algo más baja; si hay algo encima, la cara llega hasta arriba
              const encima = y + 1 < ALTO ? datos[indice(lx, y + 1, lz)] : AIRE;
              agua.cara(x, y, z, dir, CARAS[AGUA][dir.cara], encima === AIRE ? 0.88 : 1);
            }
          } else if (!esSolido(vecino)) {
            solidos.cara(x, y, z, dir, CARAS[id][dir.cara], 1);
          }
        }
      }
    }
  }
  return { solidos: solidos.geometria(), agua: agua.geometria() };
}
