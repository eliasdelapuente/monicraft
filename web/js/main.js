// MONICRAFT - constructor de bloques en 3D para el navegador.
import * as THREE from 'three';
import { Red, nombreJugador } from './red.js';
import {
  Mundo, LADO, ALTO, CH, AIRE, AGUA, LECHO, COLOCABLES, NOMBRE, NOMBRE_BIOMA,
  esSolido, esColocable, construirTrozo, obtenerAtlas, icono, columna,
} from './mundo.js';

// ------------------------------------------------------------ Configuración
const NUM_RANURAS = 3;
const RADIO_VISTA = 6;          // trozos de 16 bloques que se dibujan alrededor
const PRESUPUESTO_MS = 7;       // tiempo por fotograma para construir trozos
const VELOCIDAD = 5;
const VELOCIDAD_AGACHADO = 2;
const GRAVEDAD = 25;
const SALTO = 8.4;              // velocidad inicial del salto (~1,4 bloques)
const RADIO = 0.3;              // medio ancho del jugador
const ALTO_JUGADOR = 1.8;
const ALTO_AGACHADO = 1.5;
const OJOS = 1.62;
const OJOS_AGACHADO = 1.27;
const ALCANCE = 8;              // distancia máxima para poner / quitar bloques
const SENSIBILIDAD = 0.0022;    // radianes por píxel de ratón
const CIELO = '#87ceeb';
const AZUL_AGUA = '#1f4f8f';
const COLORES_JUGADOR = ['#e8b83a', '#3a8fe8', '#e8553a', '#9a5ae0',
                         '#3ac9b0', '#e86fb4', '#7fd13b', '#f08a2c'];

const $ = id => document.getElementById(id);
const capitalizar = s => s[0].toUpperCase() + s.slice(1);
const semillaAleatoria = () => crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff;

// ------------------------------------------------------------------- Mundo
const mundo = new Mundo();

function ponerBloque(x, y, z, id) {
  if (!mundo.dentro(x, y, z) || !esColocable(id)) return false;
  if (esSolido(mundo.get(x, y, z))) return false;     // en aire o en agua sí se puede
  mundo.set(x, y, z, id);
  return true;
}

function quitarBloque(x, y, z) {
  if (!mundo.dentro(x, y, z)) return false;
  const actual = mundo.get(x, y, z);
  if (!esSolido(actual) || actual === LECHO) return false;
  // Si hay agua al lado o encima, el hueco se llena de agua
  const agua = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]
    .some(([dx, dy, dz]) => mundo.get(x + dx, y + dy, z + dz) === AGUA);
  mundo.set(x, y, z, agua ? AGUA : AIRE);
  return true;
}

function cargarEstado(semilla, cambios) {
  mundo.reiniciar(semilla, cambios);
  borrarMallas();
}

function nuevoMundo() {
  cargarEstado(semillaAleatoria(), []);
  colocarJugador();
}

// ---------------------------------------------------------------- Escena 3D
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
$('juego').appendChild(renderer.domElement);
const lienzo = renderer.domElement;

const escena = new THREE.Scene();
escena.background = new THREE.Color(CIELO);
const nieblaAire = new THREE.Fog(CIELO, RADIO_VISTA * CH * 0.55, RADIO_VISTA * CH * 0.95);
const nieblaAgua = new THREE.Fog(AZUL_AGUA, 0.5, 14);
escena.fog = nieblaAire;
const camara = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 400);
camara.rotation.order = 'YXZ';
// Luces solo para los muñecos (los bloques llevan la sombra "pintada")
escena.add(new THREE.HemisphereLight('#ffffff', '#8a8a7a', 2.2));
const sol = new THREE.DirectionalLight('#ffffff', 1.6);
sol.position.set(0.6, 1, 0.35);
escena.add(sol);

window.addEventListener('resize', () => {
  camara.aspect = window.innerWidth / window.innerHeight;
  camara.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Mallas de los trozos cercanos
const atlas = obtenerAtlas();
const materialSolidos = new THREE.MeshBasicMaterial({ map: atlas.textura, vertexColors: true });
const materialAgua = new THREE.MeshBasicMaterial({
  map: atlas.textura, vertexColors: true, transparent: true, opacity: 0.72,
  depthWrite: false, side: THREE.DoubleSide,
});
const mallas = new Map();       // "cx,cz" -> { solidos, agua }

function quitarMalla(k) {
  const m = mallas.get(k);
  if (!m) return;
  for (const malla of [m.solidos, m.agua]) {
    if (malla) { escena.remove(malla); malla.geometry.dispose(); }
  }
  mallas.delete(k);
}

function borrarMallas() {
  for (const k of [...mallas.keys()]) quitarMalla(k);
}

function construirMalla(cx, cz) {
  const { solidos, agua } = construirTrozo(mundo, cx, cz);
  const k = cx + ',' + cz;
  quitarMalla(k);
  const m = { solidos: null, agua: null };
  if (solidos) { m.solidos = new THREE.Mesh(solidos, materialSolidos); escena.add(m.solidos); }
  if (agua) { m.agua = new THREE.Mesh(agua, materialAgua); m.agua.renderOrder = 1; escena.add(m.agua); }
  mallas.set(k, m);
}

const MAX_TROZO = Math.ceil(LADO / CH) - 1;
let fotogramas = 0;
function actualizarTrozos() {
  const pcx = Math.floor(jugador.x / CH), pcz = Math.floor(jugador.z / CH);
  // 1. Trozos que han cambiado los jugadores: al momento
  for (const k of mundo.sucios) {
    if (mallas.has(k)) construirMalla(...k.split(',').map(Number));
  }
  mundo.sucios.clear();
  // 2. Trozos que faltan, de más cerca a más lejos, sin pasarse de tiempo
  const faltan = [];
  for (let dz = -RADIO_VISTA; dz <= RADIO_VISTA; dz++) {
    for (let dx = -RADIO_VISTA; dx <= RADIO_VISTA; dx++) {
      const d = dx * dx + dz * dz;
      if (d > RADIO_VISTA * RADIO_VISTA + 1) continue;
      const cx = pcx + dx, cz = pcz + dz;
      if (cx < 0 || cz < 0 || cx > MAX_TROZO || cz > MAX_TROZO) continue;
      if (!mallas.has(cx + ',' + cz)) faltan.push([d, cx, cz]);
    }
  }
  faltan.sort((a, b) => a[0] - b[0]);
  const inicio = performance.now();
  for (const [, cx, cz] of faltan) {
    construirMalla(cx, cz);
    if (performance.now() - inicio > PRESUPUESTO_MS) break;
  }
  // 3. Lo lejano, fuera de la memoria
  if (++fotogramas % 30 === 0) {
    for (const k of [...mallas.keys()]) {
      const [cx, cz] = k.split(',').map(Number);
      if (Math.abs(cx - pcx) > RADIO_VISTA + 2 || Math.abs(cz - pcz) > RADIO_VISTA + 2) quitarMalla(k);
    }
    mundo.olvidarLejos(pcx, pcz, RADIO_VISTA + 4);
  }
}

// Contorno del bloque al que se apunta
const contorno = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004)),
  new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9 }));
contorno.visible = false;
escena.add(contorno);

// ------------------------------------------------- Muñecos de otros jugadores
function etiquetaTexto(texto, color) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = 'bold 34px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = 'rgba(0,0,0,.45)';
  const ancho = g.measureText(texto).width + 24;
  g.fillRect(128 - ancho / 2, 8, ancho, 48);
  g.fillStyle = color;
  g.fillText(texto, 128, 33);
  const textura = new THREE.CanvasTexture(c);
  textura.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: textura, transparent: true }));
  sprite.scale.set(1.6, 0.4, 1);
  return sprite;
}

class Avatar {
  constructor(id) {
    const color = COLORES_JUGADOR[id % COLORES_JUGADOR.length];
    this.grupo = new THREE.Group();
    this.cuerpo = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1, 0.35),
                                 new THREE.MeshLambertMaterial({ color }));
    this.cabeza = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5),
                                 new THREE.MeshLambertMaterial({ color: '#f1c9a5' }));
    const ojo = new THREE.MeshBasicMaterial({ color: '#111111' });
    for (const lado of [-0.11, 0.11]) {      // ojos en la cara de delante (-z)
      const e = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.02), ojo);
      e.position.set(lado, 0.05, -0.26);
      this.cabeza.add(e);
    }
    this.etiqueta = etiquetaTexto(nombreJugador(id), color);
    this.grupo.add(this.cuerpo, this.cabeza, this.etiqueta);
    this.grupo.visible = false;              // hasta saber dónde está
    this.altoCuerpo = 1.3;
    this.colocarPartes();
    escena.add(this.grupo);
    this.objetivo = null;                    // [x, y, z, giro] recibido por red
    this.agachado = false;
  }

  colocarPartes() {
    this.cuerpo.scale.y = this.altoCuerpo;
    this.cuerpo.position.y = this.altoCuerpo / 2;
    this.cabeza.position.y = this.altoCuerpo + 0.25;
    this.etiqueta.position.y = this.altoCuerpo + 0.85;
  }

  moverA(pos, agachado) {
    const primera = this.objetivo === null;
    this.objetivo = pos;
    this.agachado = agachado;
    if (primera) {
      this.grupo.position.set(pos[0], pos[1], pos[2]);
      this.grupo.rotation.y = pos[3];
      this.grupo.visible = true;
    }
  }

  seguir(dt) {
    if (!this.objetivo) return;
    const t = Math.min(1, dt * 12);
    const [x, y, z, giro] = this.objetivo;
    this.grupo.position.lerp(new THREE.Vector3(x, y, z), t);
    const vuelta = 2 * Math.PI;
    const diferencia = ((giro - this.grupo.rotation.y + Math.PI) % vuelta + vuelta) % vuelta - Math.PI;
    this.grupo.rotation.y += diferencia * t;
    this.altoCuerpo += ((this.agachado ? 1.0 : 1.3) - this.altoCuerpo) * t;
    this.colocarPartes();
  }

  destruir() {
    escena.remove(this.grupo);
    this.grupo.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); }
    });
  }
}
const avatares = new Map();     // id -> Avatar

// ------------------------------------------------------------------ Jugador
const jugador = {
  x: LADO / 2, y: 30, z: LADO / 2, vy: 0, enSuelo: false, enAgua: false, chocaLado: false,
  giro: 0, inclinacion: 0, agachado: false, ojos: OJOS,
};
const teclas = new Set();
const solido = (x, y, z) => esSolido(mundo.get(x, y, z));

function choca(px, py, pz, alto) {
  for (let x = Math.floor(px - RADIO); x <= Math.floor(px + RADIO - 1e-7); x++) {
    for (let y = Math.floor(py); y <= Math.floor(py + alto - 1e-7); y++) {
      for (let z = Math.floor(pz - RADIO); z <= Math.floor(pz + RADIO - 1e-7); z++) {
        if (solido(x, y, z)) return true;
      }
    }
  }
  return false;
}

/** ¿Hay algún bloque sólido justo debajo de los pies en (px, py, pz)? */
function haySuelo(px, py, pz) {
  const y = Math.floor(py - 0.01);
  for (let x = Math.floor(px - RADIO); x <= Math.floor(px + RADIO - 1e-7); x++) {
    for (let z = Math.floor(pz - RADIO); z <= Math.floor(pz + RADIO - 1e-7); z++) {
      if (solido(x, y, z)) return true;
    }
  }
  return false;
}

function colocarJugador() {
  // En tierra firme, lo más cerca posible del centro del mundo
  const [x, z] = mundo.buscarTierra(LADO / 2, LADO / 2);
  Object.assign(jugador, {
    x: x + 0.5, y: mundo.superficie(x, z) + 0.01, z: z + 0.5,
    vy: 0, giro: 0, inclinacion: 0,
  });
}

function moverEje(eje, d, alto) {
  if (d === 0) return;
  const p = { x: jugador.x, y: jugador.y, z: jugador.z };
  p[eje] += d;
  if (eje !== 'y') p[eje] = Math.min(LADO - RADIO - 1e-3, Math.max(RADIO + 1e-3, p[eje]));  // bordes del mundo
  if (choca(p.x, p.y, p.z, alto)) {
    if (eje === 'y') {
      if (d < 0) { jugador.y = Math.floor(p.y) + 1; jugador.enSuelo = true; }
      jugador.vy = 0;
    } else {
      jugador.chocaLado = true;
    }
    return;
  }
  // Agachado y en el suelo: no dejar que se caiga por un borde
  if (eje !== 'y' && jugador.agachado && jugador.enSuelo && !jugador.enAgua && !haySuelo(p.x, p.y, p.z)) return;
  jugador[eje] = p[eje];
  if (eje === 'y') jugador.enSuelo = false;      // sube o baja sin tocar nada: está en el aire
}

function actualizarJugador(dt) {
  const quiereAgacharse = teclas.has('ShiftLeft') || teclas.has('ShiftRight');
  if (quiereAgacharse) jugador.agachado = true;
  else if (jugador.agachado && !choca(jugador.x, jugador.y, jugador.z, ALTO_JUGADOR)) jugador.agachado = false;
  const alto = jugador.agachado ? ALTO_AGACHADO : ALTO_JUGADOR;

  // Si alguien ha puesto un bloque donde estamos, salir hacia arriba
  if (choca(jugador.x, jugador.y, jugador.z, alto)) {
    let y = Math.floor(jugador.y) + 1;
    for (let i = 0; i < ALTO + 2 && choca(jugador.x, y, jugador.z, alto); i++) y++;
    Object.assign(jugador, { y, vy: 0, enSuelo: true });
  }

  const fx = Math.floor(jugador.x), fz = Math.floor(jugador.z);
  jugador.enAgua = mundo.get(fx, Math.floor(jugador.y + 0.1), fz) === AGUA
                || mundo.get(fx, Math.floor(jugador.y + 1.1), fz) === AGUA;

  let velocidad = jugador.agachado ? VELOCIDAD_AGACHADO : VELOCIDAD;
  if (jugador.enAgua) velocidad *= 0.55;

  const adelante = (teclas.has('KeyW') ? 1 : 0) - (teclas.has('KeyS') ? 1 : 0);
  const lado = (teclas.has('KeyD') ? 1 : 0) - (teclas.has('KeyA') ? 1 : 0);
  const s = Math.sin(jugador.giro), c = Math.cos(jugador.giro);
  let mx = -s * adelante + c * lado;
  let mz = -c * adelante - s * lado;
  const largo = Math.hypot(mx, mz);
  if (largo > 0) { mx /= largo; mz /= largo; }

  const espacio = teclas.has('Space');
  if (jugador.enAgua) {
    // Nadar: se hunde despacio y con Espacio se sube; contra la orilla, se sale de un salto
    jugador.vy = Math.max(jugador.vy - 8 * dt, -2);
    if (espacio) jugador.vy = jugador.chocaLado ? SALTO : Math.min(jugador.vy + 30 * dt, 3.2);
  } else {
    if (espacio && jugador.enSuelo) { jugador.vy = SALTO; jugador.enSuelo = false; }
    jugador.vy = Math.max(jugador.vy - GRAVEDAD * dt, -40);
  }

  jugador.chocaLado = false;
  const dx = mx * velocidad * dt, dz = mz * velocidad * dt, dy = jugador.vy * dt;
  const pasos = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) / 0.1));
  for (let i = 0; i < pasos; i++) {
    moverEje('x', dx / pasos, alto);
    moverEje('z', dz / pasos, alto);
    moverEje('y', dy / pasos, alto);
  }
}

function actualizarCamara(dt) {
  const objetivo = jugador.agachado ? OJOS_AGACHADO : OJOS;
  jugador.ojos += (objetivo - jugador.ojos) * Math.min(1, dt * 12);
  camara.position.set(jugador.x, jugador.y + jugador.ojos, jugador.z);
  camara.rotation.set(jugador.inclinacion, jugador.giro, 0);
  // Bajo el agua: todo azul y se ve menos
  const p = camara.position;
  const bajoAgua = mundo.get(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) === AGUA;
  if (bajoAgua !== !$('bajo-agua').hidden) {
    escena.fog = bajoAgua ? nieblaAgua : nieblaAire;
    escena.background.set(bajoAgua ? AZUL_AGUA : CIELO);
    $('bajo-agua').hidden = !bajoAgua;
  }
}

// Rayo por la rejilla de bloques (DDA): primer bloque sólido en la mirada
const direccion = new THREE.Vector3();
function bloqueApuntado() {
  camara.getWorldDirection(direccion);
  const o = camara.position;
  let x = Math.floor(o.x), y = Math.floor(o.y), z = Math.floor(o.z);
  const paso = [Math.sign(direccion.x), Math.sign(direccion.y), Math.sign(direccion.z)];
  const delta = [Math.abs(1 / direccion.x), Math.abs(1 / direccion.y), Math.abs(1 / direccion.z)];
  const siguiente = (pos, celda, p, d) => (p === 0 ? Infinity : (p > 0 ? celda + 1 - pos : pos - celda) * d);
  const tMax = [siguiente(o.x, x, paso[0], delta[0]), siguiente(o.y, y, paso[1], delta[1]),
                siguiente(o.z, z, paso[2], delta[2])];
  let normal = [0, 0, 0];
  let t = 0;
  while (t <= ALCANCE) {
    if (mundo.dentro(x, y, z) && solido(x, y, z)) return { x, y, z, normal };
    const eje = tMax[0] < tMax[1] ? (tMax[0] < tMax[2] ? 0 : 2) : (tMax[1] < tMax[2] ? 1 : 2);
    t = tMax[eje];
    if (!Number.isFinite(t)) return null;
    tMax[eje] += delta[eje];
    if (eje === 0) x += paso[0]; else if (eje === 1) y += paso[1]; else z += paso[2];
    normal = [0, 0, 0];
    normal[eje] = -paso[eje];
  }
  return null;
}

function celdaOcupada(x, y, z) {
  // ¿Se solapa la celda con el jugador o con otro jugador?
  const solapa = (px, py, pz, alto) =>
    x < px + RADIO && x + 1 > px - RADIO && z < pz + RADIO && z + 1 > pz - RADIO
    && y < py + alto && y + 1 > py;
  if (solapa(jugador.x, jugador.y, jugador.z, jugador.agachado ? ALTO_AGACHADO : ALTO_JUGADOR)) return true;
  for (const a of avatares.values()) {
    if (a.objetivo && solapa(a.objetivo[0], a.objetivo[1], a.objetivo[2], ALTO_JUGADOR)) return true;
  }
  return false;
}

// ------------------------------------------------------- Barra y mensajes
let seleccionado = 0;
function crearBarra() {
  const casillas = $('casillas');
  COLOCABLES.forEach((id, i) => {
    const casilla = document.createElement('div');
    casilla.className = 'casilla';
    casilla.innerHTML = `<span>${i + 1}</span><div style="background-image:url(${icono(id)})"></div>`;
    casillas.appendChild(casilla);
  });
  seleccionar(0);
}

function seleccionar(i) {
  seleccionado = ((i % COLOCABLES.length) + COLOCABLES.length) % COLOCABLES.length;
  [...$('casillas').children].forEach((c, j) => c.classList.toggle('elegida', j === seleccionado));
  $('nombre-bloque').textContent = capitalizar(NOMBRE[COLOCABLES[seleccionado]]);
}

let temporizadorMensaje = null;
function mostrarMensaje(texto, segundos = 2) {
  const el = $('mensaje');
  el.textContent = texto;
  el.classList.add('visible');
  clearTimeout(temporizadorMensaje);
  temporizadorMensaje = setTimeout(() => el.classList.remove('visible'), segundos * 1000);
}

function actualizarPosicion() {
  const x = Math.floor(jugador.x), z = Math.floor(jugador.z);
  const { bioma } = columna(x, z, mundo.semilla);
  $('posicion').textContent = `x ${x} · y ${Math.floor(jugador.y)} · z ${z} · ${capitalizar(NOMBRE_BIOMA[bioma])}`;
}

// ---------------------------------------------------------- Guardar / cargar
const claveRanura = n => `monicraft-mundo-${n}`;

// Los mundos guardados con el nombre anterior del juego pasan a la clave nueva.
for (let n = 1; n <= NUM_RANURAS; n++) {
  try {
    const claveVieja = `momnicraft-mundo-${n}`;
    const viejo = localStorage.getItem(claveVieja);
    if (viejo === null) continue;
    if (localStorage.getItem(claveRanura(n)) === null) localStorage.setItem(claveRanura(n), viejo);
    if (localStorage.getItem(claveRanura(n)) === viejo) localStorage.removeItem(claveVieja);
  } catch (e) { /* almacenamiento no disponible o lleno */ }
}

/** null si está vacía; {antiguo: true} si es de la versión de 20x20. */
function leerRanura(n) {
  try {
    const datos = JSON.parse(localStorage.getItem(claveRanura(n)));
    if (!datos) return null;
    if (datos.version !== 2 || !Number.isInteger(datos.semilla) || !Array.isArray(datos.cambios)) {
      return { antiguo: true };
    }
    return datos;
  } catch (e) {
    return null;
  }
}

function guardarMundo(n) {
  const fecha = new Date().toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' });
  const datos = {
    version: 2, fecha, semilla: mundo.semilla, cambios: mundo.listaCambios(),
    jugador: [jugador.x, jugador.y, jugador.z, jugador.giro],
  };
  try {
    localStorage.setItem(claveRanura(n), JSON.stringify(datos));
    mostrarMensaje(`Mundo ${n} guardado`);
  } catch (e) {
    mostrarMensaje('No se ha podido guardar: el navegador no deja más espacio');
  }
}

function cargarMundo(n) {
  const datos = leerRanura(n);
  if (!datos || datos.antiguo) { mostrarMensaje(`La ranura ${n} no tiene un mundo que se pueda cargar`); return false; }
  cargarEstado(datos.semilla, datos.cambios);
  const p = datos.jugador;
  if (Array.isArray(p) && p.length === 4 && p.every(Number.isFinite)
      && p[0] > 0 && p[0] < LADO && p[2] > 0 && p[2] < LADO) {
    Object.assign(jugador, { x: p[0], y: p[1], z: p[2], giro: p[3], vy: 0, inclinacion: 0 });
  } else {
    colocarJugador();
  }
  mostrarMensaje(`Mundo ${n} cargado`);
  return true;
}

// ------------------------------------------------------------- Multijugador
const red = new Red({
  estadoMundo: () => ({ semilla: mundo.semilla, cambios: mundo.listaCambios() }),
  cargarEstado,
  ponerBloque,
  quitarBloque,
  tipoEn: (x, y, z) => {
    const id = mundo.get(x, y, z);
    return esSolido(id) ? id : null;
  },
  esTipo: id => Number.isInteger(id) && esColocable(id),
  vacioEn: (x, y, z) => {
    if (!mundo.dentro(x, y, z)) return null;
    const id = mundo.get(x, y, z);
    return id === AIRE || id === AGUA ? id : null;
  },
  vaciar: (x, y, z, tipo) => {
    // Lo decide el anfitrión: aire o agua (nunca la roca del fondo)
    if (tipo !== AIRE && tipo !== AGUA) return;
    if (!mundo.dentro(x, y, z) || mundo.get(x, y, z) === LECHO || mundo.get(x, y, z) === tipo) return;
    mundo.set(x, y, z, tipo);
  },
  colocarJugador,
  posicion: () => [+jugador.x.toFixed(2), +jugador.y.toFixed(2), +jugador.z.toFixed(2), +jugador.giro.toFixed(3)],
  agachado: () => jugador.agachado,
  mensaje: mostrarMensaje,
  avatar: id => {
    if (!avatares.has(id)) avatares.set(id, new Avatar(id));
    return avatares.get(id);
  },
  quitarAvatar: id => {
    const a = avatares.get(id);
    if (a) { a.destruir(); avatares.delete(id); }
  },
  quitarAvatares: () => {
    for (const a of avatares.values()) a.destruir();
    avatares.clear();
  },
  alCambiar: () => { actualizarRotulo(); if (estado === 'menu') refrescarRed(); },
  alUnirse: () => { if (estado === 'menu') cerrarMenu(); },
});

function actualizarRotulo() {
  let texto = '';
  if (red.modo === 'anfitrion' && red.preparando) texto = 'Abriendo partida…';
  else if (red.modo === 'anfitrion') texto = `Partida abierta · código ${red.codigoVisible} · ${red.numJugadores} jugador(es)`;
  else if (red.modo === 'invitado' && red.conectando) texto = `Conectando a ${red.codigoVisible}…`;
  else if (red.modo === 'invitado') texto = `Multijugador · eres ${nombreJugador(red.miId)} · ${red.numJugadores} jugador(es)`;
  $('rotulo-red').textContent = texto;
}

// -------------------------------------------------- Estados y ratón
// 'inicio': capa "haz clic para jugar"; 'jugando': ratón capturado; 'menu'
let estado = 'inicio';
let menuAbiertoEn = 0;
let pedidoMundoNuevo = 0;      // cuándo se pulsó R la primera vez

function capturarRaton() {
  try {
    const promesa = lienzo.requestPointerLock();
    if (promesa && promesa.catch) promesa.catch(() => mostrarInicio());
  } catch (e) {
    mostrarInicio();
  }
}

function mostrarInicio(texto) {
  estado = 'inicio';
  $('menu').hidden = true;
  $('inicio').hidden = false;
  document.body.classList.add('en-menu');
  if (texto) $('inicio-texto').textContent = texto;
  $('b-jugar').textContent = 'Haz clic para seguir jugando';
}

document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === lienzo) {
    estado = 'jugando';
    $('inicio').hidden = true;
    $('menu').hidden = true;
    document.body.classList.remove('en-menu');
  } else if (estado === 'jugando') {
    abrirMenu();           // se ha pulsado Esc
  }
});
document.addEventListener('pointerlockerror', () => mostrarInicio());

$('inicio').addEventListener('click', () => capturarRaton());

// Shift se lee también de los eventos del ratón: en macOS puede soltarse sin
// que llegue su keyup (por ejemplo, con Cmd pulsado).
function sincronizarShift(e) {
  if (e.shiftKey) {
    if (!teclas.has('ShiftRight')) teclas.add('ShiftLeft');
  } else {
    teclas.delete('ShiftLeft');
    teclas.delete('ShiftRight');
  }
}

document.addEventListener('mousemove', e => {
  if (estado !== 'jugando') return;
  sincronizarShift(e);
  jugador.giro -= e.movementX * SENSIBILIDAD;
  jugador.inclinacion = Math.max(-Math.PI / 2 + 0.01,
    Math.min(Math.PI / 2 - 0.01, jugador.inclinacion - e.movementY * SENSIBILIDAD));
});

lienzo.addEventListener('contextmenu', e => e.preventDefault());
lienzo.addEventListener('mousedown', e => {
  if (estado !== 'jugando') return;
  sincronizarShift(e);
  const impacto = bloqueApuntado();
  if (!impacto) return;
  const { x, y, z } = impacto;
  if (e.button === 0) {
    if (mundo.get(x, y, z) === LECHO) { mostrarMensaje('La roca del fondo no se puede romper'); return; }
    if (quitarBloque(x, y, z)) red.avisoQuitar([x, y, z]);
  } else if (e.button === 2) {
    const [nx, ny, nz] = [x + impacto.normal[0], y + impacto.normal[1], z + impacto.normal[2]];
    if (!mundo.dentro(nx, ny, nz)) {
      if (ny >= ALTO) mostrarMensaje('No se puede construir más alto');
      return;
    }
    if (celdaOcupada(nx, ny, nz)) return;
    const id = COLOCABLES[seleccionado];
    if (ponerBloque(nx, ny, nz, id)) red.avisoPoner([nx, ny, nz], id);
  }
});

document.addEventListener('wheel', e => {
  // Con Shift, muchos sistemas convierten la rueda en desplazamiento horizontal
  if (estado !== 'jugando') return;
  let d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
  if (e.deltaMode === 1) d *= 40;            // en líneas
  else if (e.deltaMode === 2) d *= 800;      // en páginas
  // El trackpad manda muchos eventos pequeños: se acumulan y se cambia cada 50 px
  if (Math.sign(d) !== Math.sign(ruedaAcumulada)) ruedaAcumulada = 0;
  ruedaAcumulada += d;
  const ahora = performance.now();
  if (Math.abs(ruedaAcumulada) >= 50 && ahora - ultimoCambioRueda > 90) {
    seleccionar(seleccionado + Math.sign(ruedaAcumulada));
    ruedaAcumulada = 0;
    ultimoCambioRueda = ahora;
  }
}, { passive: true });
let ruedaAcumulada = 0;
let ultimoCambioRueda = 0;

document.addEventListener('keydown', e => {
  if (estado === 'menu') {
    if (e.code === 'Escape' && !e.repeat && performance.now() - menuAbiertoEn > 300) atras();
    return;
  }
  if (estado === 'inicio' && e.code === 'Escape' && !e.repeat) { abrirMenu(); return; }
  if (estado !== 'jugando') return;
  if (e.metaKey || e.ctrlKey) return;    // atajos del navegador (Cmd+R, Ctrl+R...)
  teclas.add(e.code);
  if (e.code === 'Space') e.preventDefault();
  const numero = /^Digit([1-9])$/.exec(e.code);
  if (numero && Number(numero[1]) <= COLOCABLES.length) seleccionar(Number(numero[1]) - 1);
  if (e.code === 'KeyR' && !e.repeat) {
    if (red.modo === 'invitado') {
      mostrarMensaje('Solo el anfitrión puede crear un mundo nuevo');
    } else if (performance.now() - pedidoMundoNuevo > 3000) {
      // Con una sola pulsación se perdería todo lo construido: pedir otra
      pedidoMundoNuevo = performance.now();
      mostrarMensaje('¿Mundo nuevo? Se perderá lo que no hayas guardado. Pulsa R otra vez', 3);
    } else {
      pedidoMundoNuevo = 0;
      nuevoMundo();
      red.avisoMundoNuevo();
      mostrarMensaje('Mundo nuevo generado');
    }
  }
});
document.addEventListener('keyup', e => {
  // En macOS, mientras Cmd está pulsado no llegan los keyup de las demás teclas
  if (e.key === 'Meta') teclas.clear();
  else teclas.delete(e.code);
});
window.addEventListener('blur', () => teclas.clear());

// --------------------------------------------------------------- Menú
let panelActual = 'principal';
let confirmar = null;       // ranura pendiente de confirmar sobrescritura

function abrirMenu() {
  estado = 'menu';
  menuAbiertoEn = performance.now();
  teclas.clear();
  $('inicio').hidden = true;
  $('menu').hidden = false;
  document.body.classList.add('en-menu');
  if (document.pointerLockElement) document.exitPointerLock();
  mostrarPanel('principal');
}

function cerrarMenu() {
  $('menu').hidden = true;
  mostrarInicio('Construye lo que quieras, solo o con amigos.');
  capturarRaton();        // si el navegador no lo permite, queda la capa de "clic"
}

function mostrarPanel(nombre) {
  panelActual = nombre;
  confirmar = null;
  for (const s of document.querySelectorAll('[data-panel]')) s.hidden = s.dataset.panel !== nombre;
  if (nombre === 'mundos') refrescarRanuras();
  if (nombre === 'unirse') {
    red.estado = '';
    if (!red.modo) setTimeout(() => $('campo-codigo').focus(), 0);
  }
  refrescarRed();
}

function atras() {
  if (panelActual === 'principal') cerrarMenu();
  else mostrarPanel('principal');
}

document.querySelectorAll('[data-ir]').forEach(b => b.addEventListener('click', () => mostrarPanel(b.dataset.ir)));
document.querySelectorAll('[data-accion="atras"]').forEach(b => b.addEventListener('click', atras));
document.querySelector('[data-accion="volver"]').addEventListener('click', cerrarMenu);

function boton(el, texto, clase, desactivado = false) {
  el.textContent = texto;
  el.classList.toggle('peligro', clase === 'peligro');
  el.classList.toggle('gris', clase === 'gris');
  el.disabled = desactivado;
}

function refrescarRanuras() {
  const contenedor = $('ranuras');
  contenedor.innerHTML = '';
  for (let n = 1; n <= NUM_RANURAS; n++) {
    const datos = leerRanura(n);
    const valido = Boolean(datos && !datos.antiguo);
    const fila = document.createElement('div');
    fila.className = 'ranura';
    const info = document.createElement('div');
    info.className = 'info';
    if (valido) {
      const cambiados = datos.cambios.length;
      info.innerHTML = `Mundo ${n}: ${cambiados} ${cambiados === 1 ? 'bloque cambiado' : 'bloques cambiados'}`
        + `<br><small>${String(datos.fecha || '').replace(/[<>&]/g, '')}</small>`;
    } else if (datos) {
      info.innerHTML = `Mundo ${n}: <small>de la versión anterior, no se puede cargar</small>`;
    } else {
      info.textContent = `Mundo ${n}: vacío`;
    }
    const bGuardar = document.createElement('button');
    bGuardar.className = 'boton';
    if (confirmar === n) boton(bGuardar, '¿Sobrescribir?', 'peligro');
    else boton(bGuardar, 'Guardar');
    bGuardar.addEventListener('click', () => {
      // Si la ranura ya tiene un mundo, pedir un segundo clic para confirmar
      if (leerRanura(n) && confirmar !== n) {
        confirmar = n;
      } else {
        guardarMundo(n);
        confirmar = null;
      }
      refrescarRanuras();
    });
    const bCargar = document.createElement('button');
    bCargar.className = 'boton';
    boton(bCargar, 'Cargar', valido ? '' : 'gris', !valido);
    bCargar.addEventListener('click', () => {
      if (red.modo === 'invitado') {
        mostrarMensaje('No puedes cargar un mundo en la partida de otra persona');
        return;
      }
      if (cargarMundo(n)) {
        red.avisoMundoNuevo();
        cerrarMenu();
      }
    });
    fila.append(info, bGuardar, bCargar);
    contenedor.appendChild(fila);
  }
}

function refrescarRed() {
  // Panel "Abrir mundo en LAN"
  const bAbrir = $('b-abrir');
  $('b-copiar').hidden = !(red.modo === 'anfitrion' && !red.preparando);
  if (red.modo === 'anfitrion' && red.preparando) {
    $('lan-info').textContent = 'Abriendo la partida…';
    $('lan-codigo').textContent = '';
    $('lan-detalle').textContent = '';
    boton(bAbrir, 'Cancelar', 'peligro');
  } else if (red.modo === 'anfitrion') {
    $('lan-info').textContent = 'Tu mundo está abierto. Diles este código a quienes quieran unirse:';
    $('lan-codigo').textContent = red.codigoVisible;
    $('lan-detalle').textContent = `Jugadores en la partida: ${red.numJugadores}`;
    boton(bAbrir, 'Cerrar LAN', 'peligro');
  } else if (red.modo === 'invitado') {
    $('lan-info').textContent = 'Estás jugando en el mundo de otra persona. Desconéctate para abrir el tuyo.';
    $('lan-codigo').textContent = '';
    $('lan-detalle').textContent = '';
    boton(bAbrir, 'ABRIR', 'gris', true);
  } else {
    $('lan-info').textContent = 'Abre tu mundo para que otras personas se unan con un código desde su '
      + 'navegador. No hace falta estar en la misma red.';
    $('lan-codigo').textContent = '';
    $('lan-detalle').textContent = '';
    boton(bAbrir, 'ABRIR', '', !red.disponible);
  }

  // Panel "Acceder a multijugador"
  const bUnirse = $('b-unirse');
  const campo = $('campo-codigo');
  if (red.modo === 'invitado' && red.conectando) {
    $('unirse-info').textContent = `Conectando a la partida ${red.codigoVisible}…`;
    boton(bUnirse, 'Cancelar', 'peligro');
  } else if (red.modo === 'invitado') {
    $('unirse-info').textContent = `Estás conectado a ${red.codigoVisible} como ${nombreJugador(red.miId)}.`;
    boton(bUnirse, 'Desconectar', 'peligro');
  } else if (red.modo === 'anfitrion') {
    $('unirse-info').textContent = 'Tu mundo está abierto en LAN. Ciérralo para unirte a otra partida.';
    boton(bUnirse, 'Unirse', 'gris', true);
  } else {
    $('unirse-info').textContent = 'Escribe el código de la partida. Tu mundo actual se cambiará por '
      + 'el del anfitrión (guárdalo antes si quieres).';
    boton(bUnirse, 'Unirse', '', !red.disponible);
  }
  const antes = campo.disabled;
  campo.disabled = Boolean(red.modo);
  if (antes && !campo.disabled && panelActual === 'unirse') campo.focus();   // tras un fallo
  $('unirse-estado').textContent = red.estado;
}

$('b-abrir').addEventListener('click', () => {
  if (red.modo === 'anfitrion') {
    const preparando = red.preparando;
    red.salir();
    mostrarMensaje(preparando ? 'Cancelado' : 'Has cerrado tu mundo en LAN');
    return;
  }
  const error = red.abrirLan();
  if (error) mostrarMensaje(error);
});

$('b-copiar').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(red.codigoVisible);
    mostrarMensaje('Código copiado');
  } catch (e) {
    mostrarMensaje('No se ha podido copiar; apúntalo a mano');
  }
});

$('f-unirse').addEventListener('submit', e => {
  e.preventDefault();
  if (red.modo === 'invitado') {
    red.salir(red.conectando ? 'Conexión cancelada' : 'Te has desconectado de la partida');
    return;
  }
  const error = red.unirse($('campo-codigo').value);
  if (error) {
    red.estado = error;
    refrescarRed();
    $('campo-codigo').focus();
  }
});

window.addEventListener('pagehide', () => { if (red.modo) red.salir(); });

// ------------------------------------------------------------------- Bucle
let anterior = performance.now();
function bucle(ahora) {
  requestAnimationFrame(bucle);
  // Tope de 0,1 s: en equipos lentos el juego no se ralentiza, y si la
  // pestaña estuvo oculta no se da un salto enorme al volver.
  const dt = Math.min(0.1, Math.max(0, (ahora - anterior) / 1000));
  anterior = ahora;
  // No moverse hasta que el suelo de alrededor esté dibujado
  const listo = mallas.has(Math.floor(jugador.x / CH) + ',' + Math.floor(jugador.z / CH));
  if (estado === 'jugando' && listo) actualizarJugador(dt);
  actualizarCamara(dt);
  actualizarTrozos();
  const impacto = estado === 'jugando' ? bloqueApuntado() : null;
  contorno.visible = Boolean(impacto);
  if (impacto) contorno.position.set(impacto.x + 0.5, impacto.y + 0.5, impacto.z + 0.5);
  if (fotogramas % 10 === 0) actualizarPosicion();
  red.cadaFotograma();
  for (const a of avatares.values()) a.seguir(dt);
  renderer.render(escena, camara);
}

// ------------------------------------------------------------------ Inicio
crearBarra();
nuevoMundo();
actualizarRotulo();
document.body.classList.add('en-menu');
if (matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches) {
  $('aviso-movil').hidden = false;
}
if (!red.disponible) console.warn('PeerJS no se ha cargado: el multijugador no estará disponible');
requestAnimationFrame(bucle);

// Para pruebas desde la consola del navegador
window.monicraft = {
  jugador, mundo, red, teclas, avatares, mallas, camara,
  nuevoMundo, guardarMundo, cargarMundo, leerRanura, ponerBloque, quitarBloque, cargarEstado,
  colocarJugador, abrirMenu, cerrarMenu, mostrarPanel, actualizarJugador, haySuelo, bloqueApuntado,
  get estado() { return estado; },
  set estado(v) { estado = v; },
};
