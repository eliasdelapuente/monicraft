// Multijugador por internet con WebRTC (PeerJS).
//
// El anfitrión registra en el servidor de señalización de PeerJS un
// identificador que sale del código de la partida ("monicraft-k7m2qx").
// Los invitados se conectan a ese identificador; a partir de ahí los datos
// van directamente de navegador a navegador. El anfitrión manda: aplica los
// cambios de los invitados y se los reenvía a todos (también a su autor,
// para que todos los apliquen en el mismo orden).
//
// Mensajes (objetos JSON):
// El mundo se describe con su semilla y la lista de cambios de los jugadores.
//   anfitrión -> invitado: bienvenida {id, n, semilla, cambios, jugadores},
//                          mundo {n, semilla, cambios},
//                          poner {p, tipo, forzar?}, quitar {p}, pos {id, p, a},
//                          entra {id}, sale {id}, lleno, cerrar
//   invitado -> anfitrión: poner {p, tipo, n}, quitar {p, n}, pos {p, a}

const PREFIJO = 'monicraft-';
const ALFABETO = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   // sin I, L, O ni U
const LARGO_CODIGO = 6;
const MAX_INVITADOS = 7;
const ENVIOS_POR_SEGUNDO = 15;
const ESPERA_CONEXION = 15000;   // ms antes de dar por fallida la conexión

const Peer = window.Peer || (window.peerjs && window.peerjs.Peer);

export function nombreJugador(id) {
  return `Jugador ${id + 1}`;
}

function codigoAleatorio() {
  const valores = crypto.getRandomValues(new Uint32Array(LARGO_CODIGO));
  let texto = '';
  for (const v of valores) texto += ALFABETO[v % ALFABETO.length];
  return texto;
}

export function formatearCodigo(limpio) {
  return limpio.slice(0, 3) + '-' + limpio.slice(3);
}

/** Normaliza lo que escribe el usuario. Devuelve el código limpio o null. */
export function leerCodigo(texto) {
  const limpio = String(texto || '').toUpperCase().replace(/[\s-]/g, '')
    .replace(/O/g, '0').replace(/[IL]/g, '1');
  if (limpio.length !== LARGO_CODIGO) return null;
  for (const c of limpio) if (!ALFABETO.includes(c)) return null;
  return limpio;
}

/** Posición de bloque recibida por red -> [x, y, z] enteros, o null. */
export function leerClave(p) {
  if (!Array.isArray(p) || p.length !== 3) return null;
  const v = p.map(Number);
  if (v.some(n => !Number.isFinite(n) || Math.abs(n) > 10000)) return null;
  return v.map(Math.round);
}

const mundoValido = msg => Number.isInteger(msg.semilla) && Array.isArray(msg.cambios);

/** [x, y, z, giro] recibido por red -> números, o null. */
function leerPosicion(p) {
  if (!Array.isArray(p) || p.length !== 4) return null;
  const v = p.map(Number);
  if (v.some(n => !Number.isFinite(n) || Math.abs(n) > 100000)) return null;
  return v;
}

export class Red {
  /**
   * @param juego objeto con las funciones del juego que la red necesita:
   *   estadoMundo() -> {semilla, cambios}, cargarEstado(semilla, cambios),
   *   ponerBloque(x,y,z,tipo) -> bool, quitarBloque(x,y,z) -> bool,
   *   tipoEn(x,y,z) -> tipo sólido o null, esTipo(tipo),
   *   vacioEn(x,y,z) -> AIRE o AGUA si la celda está vacía, si no null,
   *   vaciar(x,y,z,tipo) deja la celda con ese vacío (AIRE o AGUA),
   *   colocarJugador(), posicion() -> [x,y,z,giro], agachado() -> bool,
   *   mensaje(texto, seg), avatar(id) -> {moverA(pos, agachado), objetivo},
   *   quitarAvatar(id), quitarAvatares(), alCambiar(), alUnirse()
   */
  constructor(juego) {
    this.juego = juego;
    this.modo = null;          // null | 'anfitrion' | 'invitado'
    this.preparando = false;   // anfitrión: esperando al servidor de señalización
    this.conectando = false;   // invitado: aún sin bienvenida
    this.peer = null;
    this.clientes = new Map(); // anfitrión: id -> DataConnection
    this.conexion = null;      // invitado: DataConnection con el anfitrión
    this.codigo = null;        // código limpio (sin guion)
    this.miId = 0;
    this.numMundo = 0;         // cambia cada vez que el anfitrión cambia de mundo
    this.siguienteId = 0;
    this.estado = '';          // último aviso para el panel de unirse
    this.ultimoEnvio = 0;
    this.ultimaPos = null;
    this.idAvatares = new Set();
    this._espera = null;
  }

  get disponible() { return Boolean(Peer); }

  get codigoVisible() { return this.codigo ? formatearCodigo(this.codigo) : ''; }

  /** ¿Hay una partida en marcha con la que compartir cambios? */
  get activa() {
    return (this.modo === 'anfitrion' && !this.preparando)
      || (this.modo === 'invitado' && !this.conectando);
  }

  get numJugadores() { return this.idAvatares.size + 1; }

  // ---------------------------------------------------------------- Abrir
  abrirLan() {
    if (!this.disponible) return 'No se ha podido cargar el sistema de conexión';
    if (this.modo) return 'Ya estás en una partida multijugador';
    this.modo = 'anfitrion';
    this.preparando = true;
    this.siguienteId = 0;
    this._crearAnfitrion(0);
    this._cambio();
    return null;
  }

  _crearAnfitrion(intento) {
    const codigo = codigoAleatorio();
    const peer = new Peer(PREFIJO + codigo.toLowerCase(), { debug: 0 });
    this.peer = peer;
    peer.on('open', () => {
      if (peer !== this.peer) return;
      if (this.preparando) {
        this.preparando = false;
        this.codigo = codigo;
        this.juego.mensaje(`Mundo abierto · código ${this.codigoVisible}`, 3);
        this._cambio();
      }
    });
    peer.on('connection', conexion => this._nuevaConexion(peer, conexion));
    peer.on('disconnected', () => {
      // Se ha perdido el servidor de señalización: las partidas ya conectadas
      // siguen, pero para que puedan entrar más hay que reconectar.
      if (peer === this.peer && !peer.destroyed) {
        setTimeout(() => { if (peer === this.peer && !peer.destroyed) peer.reconnect(); }, 2000);
      }
    });
    peer.on('error', error => {
      if (peer !== this.peer) return;
      if (error.type === 'unavailable-id' && this.preparando && intento < 5) {
        peer.destroy();
        this._crearAnfitrion(intento + 1);      // código repetido: otro
      } else if (this.preparando) {
        this.salir('No se ha podido abrir la partida. ¿Tienes conexión a internet?');
      }
      // Con la partida ya abierta, los errores de señalización no cortan a
      // los que ya están jugando.
    });
  }

  unirse(texto) {
    if (!this.disponible) return 'No se ha podido cargar el sistema de conexión';
    if (this.modo === 'anfitrion') return 'Cierra antes tu mundo en LAN';
    if (this.modo === 'invitado') return 'Ya estás conectado a una partida';
    const codigo = leerCodigo(texto);
    if (!codigo) return 'Ese código no es válido. Tiene 6 letras o números, como ABC-123';
    this.modo = 'invitado';
    this.conectando = true;
    this.codigo = codigo;
    this.estado = 'Conectando…';
    const peer = new Peer({ debug: 0 });
    this.peer = peer;
    this._espera = setTimeout(() => {
      if (peer === this.peer && this.conectando) {
        this.salir('No se ha podido conectar. Comprueba el código y que la partida siga abierta');
      }
    }, ESPERA_CONEXION);
    peer.on('open', () => {
      if (peer !== this.peer) return;
      // Serialización binaria (la de serie): trocea los mensajes grandes,
      // como el mundo entero. La 'json' de PeerJS descarta los de más de 16 KB.
      const conexion = peer.connect(PREFIJO + codigo.toLowerCase(), { reliable: true });
      this.conexion = conexion;
      conexion.on('data', msg => {
        if (conexion === this.conexion) this._mensajeDelAnfitrion(msg);
      });
      const fin = () => {
        if (conexion !== this.conexion) return;
        this.salir(this.conectando ? 'No se ha podido conectar con la partida'
                                   : 'Se ha cerrado la conexión con el anfitrión');
      };
      conexion.on('close', fin);
      // Un error al enviar un mensaje no es una desconexión: si la conexión
      // se cae de verdad, llega 'close'.
      conexion.on('error', error => console.warn('Conexión con el anfitrión:', error));
    });
    peer.on('error', error => {
      // Ya dentro de la partida, los errores del servidor de señalización no
      // importan: los datos van directos al anfitrión.
      if (peer !== this.peer || !this.conectando) return;
      this.salir(error.type === 'peer-unavailable'
        ? 'No hay ninguna partida abierta con ese código'
        : 'No se ha podido conectar. ¿Tienes conexión a internet?');
    });
    this._cambio();
    return null;
  }

  /** Sale de la partida (anfitrión o invitado). El mundo se queda como está. */
  salir(aviso) {
    clearTimeout(this._espera);
    const peer = this.peer;
    const conexiones = [...this.clientes.values()];
    if (this.conexion) conexiones.push(this.conexion);
    this.peer = null;
    this.conexion = null;
    this.clientes.clear();
    for (const c of conexiones) {
      try { if (this.modo === 'anfitrion' && c.open) c.send({ t: 'cerrar' }); } catch (e) { /* nada */ }
    }
    // Un momento para que salga el aviso de cierre antes de cortar.
    setTimeout(() => {
      for (const c of conexiones) { try { c.close(); } catch (e) { /* nada */ } }
      if (peer) { try { peer.destroy(); } catch (e) { /* nada */ } }
    }, 300);
    this.juego.quitarAvatares();
    this.idAvatares.clear();
    this.modo = null;
    this.preparando = false;
    this.conectando = false;
    this.codigo = null;
    this.miId = 0;
    this.ultimaPos = null;
    if (aviso) {
      this.estado = aviso;
      this.juego.mensaje(aviso, 3);
    }
    this._cambio();
  }

  // ------------------------------------------------- Avisar de lo que hago
  _difundir(msg, excepto) {
    if (this.modo === 'anfitrion') {
      for (const [id, c] of this.clientes) {
        if (id !== excepto && c.open) c.send(msg);
      }
    } else if (this.modo === 'invitado' && this.conexion && this.conexion.open) {
      this.conexion.send(msg);
    }
  }

  avisoPoner(p, tipo) {
    if (this.activa) this._difundir({ t: 'poner', p, tipo, n: this.numMundo });
  }

  avisoQuitar(p) {
    if (!this.activa) return;
    const msg = { t: 'quitar', p, n: this.numMundo };
    if (this.modo === 'anfitrion') msg.tipo = this.juego.vacioEn(...p);   // aire o agua, como aquí
    this._difundir(msg);
  }

  /** El anfitrión ha cambiado de mundo: se lo manda entero a todos. */
  avisoMundoNuevo() {
    if (this.modo === 'anfitrion') {
      this.numMundo += 1;
      this._difundir({ t: 'mundo', n: this.numMundo, ...this.juego.estadoMundo() });
    }
  }

  /** Cada fotograma: mandar mi posición de vez en cuando. */
  cadaFotograma() {
    if (!this.activa) return;
    const ahora = performance.now();
    if (ahora - this.ultimoEnvio < 1000 / ENVIOS_POR_SEGUNDO) return;
    const p = this.juego.posicion();
    const a = this.juego.agachado();
    const clave = JSON.stringify([p, a]);
    if (clave === this.ultimaPos && ahora - this.ultimoEnvio < 1000) return;
    this.ultimoEnvio = ahora;
    this.ultimaPos = clave;
    this._difundir({ t: 'pos', id: this.miId, p, a });
  }

  // ------------------------------------------------------------ Anfitrión
  _nuevaConexion(peer, conexion) {
    if (peer !== this.peer || this.modo !== 'anfitrion') { conexion.close(); return; }
    let id = null;
    conexion.on('open', () => {
      if (peer !== this.peer) { conexion.close(); return; }
      if (this.clientes.size >= MAX_INVITADOS) {
        conexion.send({ t: 'lleno' });
        setTimeout(() => conexion.close(), 500);
        return;
      }
      // Los números no se reutilizan: un aviso tardío de una conexión vieja
      // nunca se confunde con la de un jugador nuevo.
      id = ++this.siguienteId;
      const jugadores = { 0: this.juego.posicion() };
      for (const otro of this.idAvatares) {
        const objetivo = this.juego.avatar(otro).objetivo;
        if (objetivo) jugadores[otro] = objetivo;
      }
      conexion.send({ t: 'bienvenida', id, n: this.numMundo, ...this.juego.estadoMundo(), jugadores });
      this._difundir({ t: 'entra', id });
      this.clientes.set(id, conexion);
      this._crearAvatar(id);
      this.juego.mensaje(`${nombreJugador(id)} se ha unido`);
      this._cambio();
    });
    conexion.on('data', msg => {
      if (id !== null && this.clientes.get(id) === conexion) {
        try { this._mensajeDeInvitado(id, msg); } catch (e) { console.warn('Mensaje raro', e); }
      }
    });
    const fin = () => {
      if (id === null || this.clientes.get(id) !== conexion) return;
      this.clientes.delete(id);
      this._quitarAvatar(id);
      this._difundir({ t: 'sale', id });
      this.juego.mensaje(`${nombreJugador(id)} se ha ido`);
      this._cambio();
    };
    conexion.on('close', fin);
    conexion.on('error', error => console.warn(`Conexión con ${nombreJugador(id ?? 0)}:`, error));
  }

  _mensajeDeInvitado(id, msg) {
    if (!msg || typeof msg !== 'object') return;
    const t = msg.t;
    // Hecho en un mundo anterior: el invitado ya está recibiendo el nuevo.
    if ((t === 'poner' || t === 'quitar') && msg.n !== this.numMundo) return;
    if (t === 'poner') {
      const p = leerClave(msg.p);
      if (!p || !this.juego.esTipo(msg.tipo)) return;
      if (this.juego.ponerBloque(...p, msg.tipo)) {
        this._difundir({ t: 'poner', p, tipo: msg.tipo });
      } else {
        // Ya había algo ahí: que el invitado vea lo que hay de verdad.
        const real = this.juego.tipoEn(...p);
        if (real) this.clientes.get(id).send({ t: 'poner', p, tipo: real, forzar: true });
      }
    } else if (t === 'quitar') {
      const p = leerClave(msg.p);
      if (!p) return;
      // El anfitrión decide si el hueco queda con aire o con agua, y lo dice
      if (this.juego.quitarBloque(...p)) {
        this._difundir({ t: 'quitar', p, tipo: this.juego.vacioEn(...p) });
      } else {
        const vacio = this.juego.vacioEn(...p);
        const cliente = this.clientes.get(id);
        if (cliente) {
          if (vacio !== null) cliente.send({ t: 'quitar', p, tipo: vacio });
          else if (this.juego.tipoEn(...p)) cliente.send({ t: 'poner', p, tipo: this.juego.tipoEn(...p), forzar: true });
        }
      }
    } else if (t === 'pos') {
      const p = leerPosicion(msg.p);
      if (!p) return;
      const a = Boolean(msg.a);
      this._crearAvatar(id).moverA(p, a);
      this._difundir({ t: 'pos', id, p, a }, id);
    }
  }

  // ------------------------------------------------------------- Invitado
  _mensajeDelAnfitrion(msg) {
    if (!msg || typeof msg !== 'object') return;
    const t = msg.t;
    if (t === 'bienvenida') {
      if (!mundoValido(msg)) return;
      clearTimeout(this._espera);
      this.miId = Number(msg.id) || 1;
      this.numMundo = msg.n || 0;
      this.juego.cargarEstado(msg.semilla, msg.cambios);
      this.juego.colocarJugador();
      if (msg.jugadores && typeof msg.jugadores === 'object') {
        for (const [texto, pos] of Object.entries(msg.jugadores)) {
          const id = Number(texto);
          const p = leerPosicion(pos);
          if (p && Number.isInteger(id) && id !== this.miId) this._crearAvatar(id).moverA(p, false);
        }
      }
      this.conectando = false;
      this.estado = '';
      this.juego.mensaje(`Te has unido a la partida como ${nombreJugador(this.miId)}`, 3);
      this.juego.alUnirse();
      this._cambio();
    } else if (t === 'lleno') {
      this.salir('La partida está llena');
    } else if (t === 'cerrar') {
      this.salir('El anfitrión ha cerrado la partida');
    } else if (this.conectando) {
      // hasta la bienvenida no hay mundo compartido
    } else if (t === 'mundo') {
      if (mundoValido(msg)) {
        this.numMundo = msg.n || 0;
        this.juego.cargarEstado(msg.semilla, msg.cambios);
        this.juego.colocarJugador();
        this.juego.mensaje('El anfitrión ha cambiado de mundo');
      }
    } else if (t === 'poner') {
      const p = leerClave(msg.p);
      if (!p || !this.juego.esTipo(msg.tipo)) return;
      if (msg.forzar) this.juego.quitarBloque(...p);
      this.juego.ponerBloque(...p, msg.tipo);
    } else if (t === 'quitar') {
      const p = leerClave(msg.p);
      if (!p) return;
      // Lo que diga el anfitrión (aire o agua), aunque aquí ya estuviera quitado
      if (msg.tipo === undefined) this.juego.quitarBloque(...p);
      else this.juego.vaciar(...p, msg.tipo);
    } else if (t === 'pos') {
      const p = leerPosicion(msg.p);
      const id = msg.id;
      if (p && Number.isInteger(id) && id !== this.miId) this._crearAvatar(id).moverA(p, Boolean(msg.a));
    } else if (t === 'entra') {
      if (Number.isInteger(msg.id) && msg.id !== this.miId) {
        this._crearAvatar(msg.id);
        this.juego.mensaje(`${nombreJugador(msg.id)} se ha unido`);
        this._cambio();
      }
    } else if (t === 'sale') {
      if (Number.isInteger(msg.id)) {
        this._quitarAvatar(msg.id);
        this.juego.mensaje(`${nombreJugador(msg.id)} se ha ido`);
        this._cambio();
      }
    }
  }

  // ------------------------------------------------------------- Muñecos
  _crearAvatar(id) {
    this.idAvatares.add(id);
    return this.juego.avatar(id);
  }

  _quitarAvatar(id) {
    this.idAvatares.delete(id);
    this.juego.quitarAvatar(id);
  }

  _cambio() { this.juego.alCambiar(); }
}
