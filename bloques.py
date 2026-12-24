"""
BLOQUES - un pequeño constructor de bloques en 3D hecho con Ursina.

Controles
---------
  W A S D        moverse
  Ratón          mirar
  Espacio        saltar
  Clic izquierdo quitar bloque
  Clic derecho   poner bloque
  Shift          agacharse (más lento y no te caes por los bordes)
  1 - 6          elegir tipo de bloque (o rueda del ratón)
  R              generar un mundo nuevo
  Esc            abrir / cerrar el menú (volver, controles, mundos guardados,
                 abrir mundo en LAN y acceder a multijugador)
  Shift + Q      salir
"""

import ipaddress
import json
import os
import math
import queue
import random
import socket
import threading
import time as reloj
from datetime import datetime
from pathlib import Path

from ursina import (
    Ursina, Entity, Text, Vec3, color, camera, mouse,
    scene, invoke, destroy, window, Vec2, raycast, held_keys, lerp,
    application,
)
from ursina import time as ursina_time
from ursina.prefabs.button import Button
from ursina.prefabs.input_field import InputField
from ursina.prefabs.first_person_controller import FirstPersonController


# --------------------------------------------------------------------------
# Configuración
# --------------------------------------------------------------------------
TAMANO_MUNDO = 20          # el mundo es de TAMANO_MUNDO x TAMANO_MUNDO columnas
ALTURA_MAXIMA = 4          # altura máxima del terreno
CARPETA = Path(__file__).parent
ARCHIVO_ANTIGUO = CARPETA / 'mundo_guardado.json'   # formato de antes (una sola ranura)
NUM_RANURAS = 3

VELOCIDAD = 6
VELOCIDAD_AGACHADO = 2.5
ALTURA_OJOS = 2             # altura de la cámara de pie
ALTURA_OJOS_AGACHADO = 1.45 # altura de la cámara agachado

# Tipos de bloque: nombre -> (color, textura)
TIPOS_BLOQUE = {
    'hierba':   (color.hex('#5fbf4a'), 'white_cube'),
    'tierra':   (color.hex('#8b5a2b'), 'white_cube'),
    'piedra':   (color.hex('#8f8f99'), 'white_cube'),
    'madera':   (color.hex('#c8955c'), 'white_cube'),
    'arena':    (color.hex('#f0d98c'), 'white_cube'),
    'ladrillo': (color.hex('#c0503c'), 'brick'),
}
NOMBRES_BLOQUE = list(TIPOS_BLOQUE.keys())


app = Ursina(title='Monicraft', borderless=False)
window.color = color.hex('#87ceeb')
# Ursina solo ajusta el tamaño de la interfaz cuando la ventana cambia de
# proporción; si se abre ya con su tamaño final, la interfaz se queda enorme
# (todo ampliado unas 20 veces). Forzamos el ajuste al arrancar.
window.update_aspect_ratio()

# Diccionario posición -> bloque, para saber qué hay en cada casilla
bloques = {}


# --------------------------------------------------------------------------
# Bloque
# --------------------------------------------------------------------------
class Bloque(Entity):
    def __init__(self, posicion=(0, 0, 0), tipo='hierba'):
        tinte, textura = TIPOS_BLOQUE[tipo]
        # Pequeña variación de brillo para que el terreno no se vea plano
        variacion = random.uniform(0.92, 1.0)
        super().__init__(
            parent=scene,
            position=posicion,
            model='cube',
            origin_y=0.5,
            texture=textura,
            color=color.rgba(tinte[0] * variacion, tinte[1] * variacion,
                             tinte[2] * variacion, 1),
            collider='box',
        )
        self.color_base = self.color
        self.color_resaltado = color.rgba(min(tinte[0] * 1.25, 1),
                                          min(tinte[1] * 1.25, 1),
                                          min(tinte[2] * 1.25, 1), 1)
        self.tipo = tipo
        # Guardamos la clave: tras destroy() ya no se puede leer self.x
        self._clave = (round(self.x), round(self.y), round(self.z))
        bloques[self._clave] = self

    def clave(self):
        return self._clave


def poner_bloque(posicion, tipo):
    clave = tuple(round(v) for v in posicion)
    if clave in bloques:
        return None
    return Bloque(posicion=clave, tipo=tipo)


def quitar_bloque(bloque):
    bloques.pop(bloque.clave(), None)
    destroy(bloque)


def quitar_en(clave):
    """Quita el bloque de la casilla `clave` si hay uno. Devuelve si lo quitó."""
    bloque = bloques.get(clave)
    if bloque is None:
        return False
    quitar_bloque(bloque)
    return True


def datos_bloques():
    return [[*clave, b.tipo] for clave, b in bloques.items()]


def poner_bloques(lista):
    """Sustituye el mundo entero por la lista [[x, y, z, tipo], ...]."""
    borrar_mundo()
    for entrada in lista:
        try:
            x, y, z, tipo = entrada
        except (TypeError, ValueError):
            continue
        if tipo in TIPOS_BLOQUE:
            poner_bloque((x, y, z), tipo)


def borrar_mundo():
    for bloque in list(bloques.values()):
        destroy(bloque)
    bloques.clear()


# --------------------------------------------------------------------------
# Generación de terreno
# --------------------------------------------------------------------------
def altura_terreno(x, z, semilla):
    """Colinas suaves combinando ondas (sin librerías externas)."""
    h = (math.sin((x + semilla) * 0.35) + math.cos((z - semilla) * 0.3)
         + 0.5 * math.sin((x + z + semilla) * 0.6))
    return max(1, round((h + 2.5) / 5 * ALTURA_MAXIMA))


def generar_mundo():
    borrar_mundo()
    semilla = random.uniform(0, 100)
    for x in range(TAMANO_MUNDO):
        for z in range(TAMANO_MUNDO):
            h = altura_terreno(x, z, semilla)
            for y in range(h):
                if y == h - 1:
                    tipo = 'arena' if h == 1 else 'hierba'
                elif y < h - 2:
                    tipo = 'piedra'
                else:
                    tipo = 'tierra'
                Bloque(posicion=(x, y, z), tipo=tipo)

    # Unos cuantos árboles
    for _ in range(4):
        x = random.randint(2, TAMANO_MUNDO - 3)
        z = random.randint(2, TAMANO_MUNDO - 3)
        suelo = altura_terreno(x, z, semilla)
        if suelo <= 1:
            continue
        for y in range(suelo, suelo + 3):
            poner_bloque((x, y, z), 'madera')
        copa = suelo + 3
        for dx in (-1, 0, 1):
            for dz in (-1, 0, 1):
                poner_bloque((x + dx, copa, z + dz), 'hierba')
        poner_bloque((x, copa + 1, z), 'hierba')

    colocar_jugador()


def colocar_jugador():
    centro = TAMANO_MUNDO // 2
    cx = cz = centro
    # Si la columna central está vacía (se ha picado entera), usar la columna
    # con bloques más cercana al centro; si no, te caerías sin fin.
    if bloques and not any(k[0] == centro and k[2] == centro for k in bloques):
        cx, _, cz = min(bloques, key=lambda k: (k[0] - centro) ** 2
                                               + (k[2] - centro) ** 2)
    y_max = max((k[1] for k in bloques if k[0] == cx and k[2] == cz),
                default=0)
    jugador.position = Vec3(cx, y_max + 2, cz)
    jugador.rotation_y = 0
    jugador.air_time = 0


# --------------------------------------------------------------------------
# Guardar y cargar (3 ranuras: mundo_1.json, mundo_2.json, mundo_3.json)
# --------------------------------------------------------------------------
def archivo_ranura(n):
    return CARPETA / f'mundo_{n}.json'


def leer_ranura(n):
    """Devuelve los datos de la ranura n (dict) o None si está vacía o rota.
    Acepta también el formato antiguo (una lista de bloques)."""
    archivo = archivo_ranura(n)
    if not archivo.exists():
        return None
    try:
        datos = json.loads(archivo.read_text())
    except (OSError, ValueError):
        return None
    if isinstance(datos, list):
        datos = {'bloques': datos}
    if not isinstance(datos, dict) or not isinstance(datos.get('bloques'), list):
        return None
    return datos


def migrar_guardado_antiguo():
    """Si existe el mundo_guardado.json de la versión anterior y la ranura 1
    está libre, lo copia a la ranura 1 (el archivo antiguo no se toca)."""
    if not ARCHIVO_ANTIGUO.exists() or archivo_ranura(1).exists():
        return
    try:
        bloques_antiguos = json.loads(ARCHIVO_ANTIGUO.read_text())
    except (OSError, ValueError):
        return
    if not isinstance(bloques_antiguos, list):
        return
    fecha = datetime.fromtimestamp(ARCHIVO_ANTIGUO.stat().st_mtime)
    archivo_ranura(1).write_text(json.dumps({
        'fecha': fecha.strftime('%d/%m/%Y %H:%M'),
        'bloques': bloques_antiguos,
    }))


def guardar_mundo(n):
    datos = {
        'fecha': datetime.now().strftime('%d/%m/%Y %H:%M'),
        'jugador': [jugador.x, jugador.y, jugador.z, jugador.rotation_y],
        'bloques': datos_bloques(),
    }
    archivo_ranura(n).write_text(json.dumps(datos))
    mostrar_mensaje(f'Mundo {n} guardado ({len(datos["bloques"])} bloques)')


def cargar_mundo(n):
    datos = leer_ranura(n)
    if datos is None:
        mostrar_mensaje(f'La ranura {n} está vacía')
        return False
    poner_bloques(datos['bloques'])
    pos = datos.get('jugador')
    if isinstance(pos, list) and len(pos) == 4:
        jugador.position = Vec3(pos[0], pos[1], pos[2])
        jugador.rotation_y = pos[3]
    else:
        colocar_jugador()
    mostrar_mensaje(f'Mundo {n} cargado ({len(bloques)} bloques)')
    return True


# --------------------------------------------------------------------------
# Interfaz: barra de bloques y mensajes
# --------------------------------------------------------------------------
class BarraBloques(Entity):
    def __init__(self):
        super().__init__(parent=camera.ui, y=-0.42)
        self.seleccionado = 0
        separacion = 0.09
        inicio = -separacion * (len(NOMBRES_BLOQUE) - 1) / 2
        self.casillas = []
        for i, nombre in enumerate(NOMBRES_BLOQUE):
            tinte, textura = TIPOS_BLOQUE[nombre]
            Entity(parent=self, model='quad', color=color.rgba(0, 0, 0, .55),
                   scale=0.08, x=inicio + i * separacion)
            casilla = Entity(parent=self, model='quad', color=tinte,
                             texture=textura, scale=0.065,
                             x=inicio + i * separacion)
            Text(parent=self, text=str(i + 1), x=inicio + i * separacion - 0.035,
                 y=0.035, scale=0.7, color=color.white)
            self.casillas.append(casilla)
        self.marco = Entity(parent=self, model='quad', color=color.white,
                            scale=0.088, z=0.01)
        self.nombre = Text(parent=self, y=0.07, origin=(0, 0),
                           color=color.white, scale=1.1)
        self.seleccionar(0)

    def seleccionar(self, indice):
        self.seleccionado = indice % len(NOMBRES_BLOQUE)
        self.marco.x = self.casillas[self.seleccionado].x
        self.nombre.text = NOMBRES_BLOQUE[self.seleccionado].capitalize()

    @property
    def tipo(self):
        return NOMBRES_BLOQUE[self.seleccionado]


mensaje = Text(text='', origin=(0, 0), y=0.4, z=-0.5, scale=1.5,
               color=color.white)
mensaje.visible = False
_mensaje_id = 0


def mostrar_mensaje(texto, segundos=2):
    """Muestra un aviso arriba. Si llega otro antes de que se oculte este,
    el temporizador antiguo ya no lo esconde antes de tiempo."""
    global _mensaje_id
    _mensaje_id += 1
    mi_id = _mensaje_id
    mensaje.text = texto
    mensaje.visible = True

    def ocultar():
        if _mensaje_id == mi_id:
            mensaje.visible = False
    invoke(ocultar, delay=segundos)


ayuda = Text(
    text='Clic izq: quitar   Clic der: poner   1-6: bloque   '
         'Shift: agacharse   R: nuevo   Esc: menú',
    position=window.top_left + Vec3(0.02, -0.02, 0), scale=0.8,
    color=color.rgba(1, 1, 1, .85),
)


# --------------------------------------------------------------------------
# Jugador y lógica
# --------------------------------------------------------------------------
class Jugador(FirstPersonController):
    """Controlador en primera persona que NO toca el ratón: Ursina, al
    capturarlo, recoloca el puntero en cada fotograma y en macOS se pelea
    con nuestro propio giro de cámara. El ratón lo gestionamos nosotros."""
    def on_enable(self):
        pass

    def on_disable(self):
        pass

    @property
    def agachado(self):
        return bool(held_keys['shift'] or held_keys['left shift']
                    or held_keys['right shift'])

    def update(self):
        agachado = self.agachado
        self.speed = VELOCIDAD_AGACHADO if agachado else VELOCIDAD
        # Bajar / subir la cámara de forma suave
        objetivo = ALTURA_OJOS_AGACHADO if agachado else ALTURA_OJOS
        self.camera_pivot.y = lerp(self.camera_pivot.y, objetivo,
                                   min(1, ursina_time.dt * 12))

        if not (agachado and self.grounded):
            super().update()
            return

        # Agachado y en el suelo: no dejar que se caiga por un borde.
        antes = self.position
        super().update()
        y = antes.y
        if hay_suelo(self.x, y, self.z):
            return
        # Al pisar el vacío el controlador ya ha empezado la caída en este
        # mismo fotograma: hay que deshacerla además del paso.
        self.y = y
        self.grounded = True
        self.air_time = 0
        # Probar a deshacer solo un eje, para poder deslizarse por el borde
        if hay_suelo(antes.x, y, self.z):
            self.x = antes.x
        elif hay_suelo(self.x, y, antes.z):
            self.z = antes.z
        else:
            self.x, self.z = antes.x, antes.z


def hay_suelo(x, y, z):
    """¿Hay un bloque justo debajo de los pies en (x, y, z)?"""
    return raycast(Vec3(x, y + 0.5, z), Vec3(0, -1, 0), distance=0.6,
                   ignore=(jugador,)).hit


jugador = Jugador(speed=VELOCIDAD, jump_height=1.3)
jugador.cursor.color = color.white
jugador.cursor.scale = 0.004            # punto de mira pequeño
jugador.mouse_sensitivity = Vec2(0, 0)   # el giro lo hace girar_camara()
mouse.locked = False                     # Ursina deja de mover el puntero
barra = BarraBloques()

SENSIBILIDAD_RATON = 0.15   # grados por píxel de movimiento
raton_capturado = False
_anterior = None            # posición del puntero en el fotograma anterior
_LOG = open(os.environ['BLOQUES_LOG'], 'w', buffering=1) if os.environ.get('BLOQUES_LOG') else None


def capturar_raton(valor):
    """Captura (oculta y bloquea) o libera el ratón."""
    global raton_capturado, _anterior
    raton_capturado = valor
    _anterior = None
    window.set_mouse_mode(window.M_relative if valor else window.M_absolute)
    window.set_cursor_hidden(valor)
    app.win.requestProperties(window)
    jugador.enabled = valor


def _leer_puntero():
    p = app.win.getPointer(0)
    return p.getX(), p.getY()


def girar_camara():
    """Gira la cámara según cuánto se ha movido el puntero desde el último
    fotograma. Con el ratón capturado (modo relativo) macOS va sumando el
    movimiento sin límite, así que NO recolocamos el puntero: hacerlo
    provocaba que la cámara rebotase a su posición anterior."""
    global _anterior
    if not raton_capturado:
        return
    x, y = _leer_puntero()
    if _anterior is None:               # recién capturado: no dar un salto
        _anterior = (x, y)
        return
    dx, dy = x - _anterior[0], y - _anterior[1]
    _anterior = (x, y)
    if abs(dx) > 400 or abs(dy) > 400:  # salto raro (p. ej. al volver a la ventana)
        dx = dy = 0
    if _LOG:
        _LOG.write(f'{x:.1f} {y:.1f} dx={dx:.1f} dy={dy:.1f}\n')
    jugador.rotation_y += dx * SENSIBILIDAD_RATON
    jugador.camera_pivot.rotation_x = max(-90, min(90,
        jugador.camera_pivot.rotation_x + dy * SENSIBILIDAD_RATON))


ALCANCE = 8                 # distancia máxima para poner / quitar bloques
_resaltado = None


def bloque_apuntado():
    """Bloque al que apunta el centro de la pantalla (el punto de mira)."""
    impacto = raycast(camera.world_position, camera.forward,
                      distance=ALCANCE, ignore=(jugador,))
    objetivo = impacto.entity if impacto.hit else None
    if not isinstance(objetivo, Bloque) or bloques.get(objetivo.clave()) is not objetivo:
        return None
    return impacto


def resaltar_apuntado():
    global _resaltado
    impacto = bloque_apuntado()
    nuevo = impacto.entity if impacto else None
    if nuevo is _resaltado:
        return
    if _resaltado is not None and bloques.get(_resaltado.clave()) is _resaltado:
        _resaltado.color = _resaltado.color_base
    if nuevo is not None:
        nuevo.color = nuevo.color_resaltado
    _resaltado = nuevo


# --------------------------------------------------------------------------
# Multijugador en red local (LAN)
# --------------------------------------------------------------------------
# El anfitrión abre un servidor TCP. El código que se comparte guarda su IP
# de la red local y el puerto, así que no hace falta ningún servidor externo:
# los demás se conectan directamente si están en la misma red (wifi o cable).
# Cada mensaje es un objeto JSON en una línea. El anfitrión manda: aplica los
# cambios de los invitados y se los reenvía al resto.
PUERTO_BASE = 47810
NUM_PUERTOS = 8             # si el puerto está ocupado se prueba el siguiente
MAX_INVITADOS = 7
LATIDO = 3                  # segundos sin enviar nada -> se manda un latido
SIN_RESPUESTA = 15          # segundos sin recibir nada -> conexión perdida
ENVIOS_POR_SEGUNDO = 15     # posiciones por segundo que se mandan
ALFABETO = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'   # base 32 sin I, L, O ni U
COLORES_JUGADOR = [color.hex(c) for c in (
    '#e8b83a', '#3a8fe8', '#e8553a', '#9a5ae0',
    '#3ac9b0', '#e86fb4', '#7fd13b', '#f08a2c')]


def ip_local():
    """IP de este equipo en la red local. No envía nada: conectar un socket
    UDP solo sirve para que el sistema elija la interfaz de salida."""
    # Primero la ruta por defecto; una VPN que solo enruta 10.0.0.0/8 haría
    # que 10.x eligiera la interfaz de la VPN en vez de la de la red local.
    for destino in ('8.8.8.8', '10.254.254.254'):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect((destino, 80))
            ip = s.getsockname()[0]
            if not ip.startswith('127.') and ip != '0.0.0.0':
                return ip
        except OSError:
            pass
        finally:
            s.close()
    return '127.0.0.1'


def _control(cifras):
    return sum((i + 1) * c for i, c in enumerate(cifras)) % 31


def crear_codigo(ip, desplazamiento):
    """IP (32 bits) + desplazamiento del puerto (3 bits) -> 7 letras, más
    una de control para detectar erratas. Ejemplo: 'K7M2-4QXB'."""
    valor = (int(ipaddress.IPv4Address(ip)) << 3) | desplazamiento
    cifras = []
    for _ in range(7):
        cifras.append(valor & 31)
        valor >>= 5
    cifras.reverse()
    cifras.append(_control(cifras))
    texto = ''.join(ALFABETO[c] for c in cifras)
    return texto[:4] + '-' + texto[4:]


def leer_codigo(texto):
    """Devuelve (ip, puerto) a partir de un código, o None si no es válido."""
    limpio = ''.join(texto.upper().split()).replace('-', '')
    limpio = limpio.replace('O', '0').replace('I', '1').replace('L', '1')
    if len(limpio) != 8 or any(c not in ALFABETO for c in limpio):
        return None
    cifras = [ALFABETO.index(c) for c in limpio]
    if _control(cifras[:7]) != cifras[7]:
        return None
    valor = 0
    for c in cifras[:7]:
        valor = valor * 32 + c
    return str(ipaddress.IPv4Address(valor >> 3)), PUERTO_BASE + (valor & 7)


def leer_clave(p):
    """Convierte una posición recibida por red en una clave (x, y, z) segura."""
    if not isinstance(p, list) or len(p) != 3:
        return None
    try:
        clave = tuple(int(round(float(v))) for v in p)
    except (TypeError, ValueError, OverflowError):
        return None
    if any(abs(v) > 10000 for v in clave):
        return None
    return clave


def leer_posicion(p):
    """[x, y, z, giro] recibido por red -> lista de floats, o None."""
    if not isinstance(p, list) or len(p) != 4:
        return None
    try:
        valores = [float(v) for v in p]
    except (TypeError, ValueError):
        return None
    if any(not math.isfinite(v) or abs(v) > 100000 for v in valores):
        return None
    return valores


class Conexion:
    """Un socket TCP que envía y recibe mensajes JSON, uno por línea.
    Un hilo lee y deja los mensajes en la cola común; otro hilo envía, para
    que el juego nunca se quede esperando a la red."""

    def __init__(self, sock, ident, cola, generacion):
        self.sock = sock
        self.id = ident
        self.cola = cola
        self.generacion = generacion
        self.viva = True
        self.ultimo = reloj.monotonic()     # último mensaje recibido
        self._salida = queue.Queue()
        sock.settimeout(None)
        try:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass
        threading.Thread(target=self._leer, daemon=True).start()
        threading.Thread(target=self._escribir, daemon=True).start()

    def _leer(self):
        try:
            with self.sock.makefile('r', encoding='utf-8') as archivo:
                for linea in archivo:
                    self.ultimo = reloj.monotonic()
                    try:
                        msg = json.loads(linea)
                    except ValueError:
                        continue
                    if isinstance(msg, dict):
                        self.cola.put((self.generacion, 'msg', self.id, msg))
        except (OSError, UnicodeDecodeError):
            pass
        self.cola.put((self.generacion, 'fin', self.id, None))
        self.cerrar()

    def _escribir(self):
        while True:
            try:
                datos = self._salida.get(timeout=LATIDO)
            except queue.Empty:
                datos = b'{"t":"ping"}\n'   # latido: "sigo aquí"
            if datos is None:
                break
            try:
                self.sock.sendall(datos)
            except OSError:
                self.viva = False
                break
        # Se cierra aquí, después de mandar lo pendiente (p. ej. el aviso de
        # que se cierra la partida). Esto también despierta al hilo lector.
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass

    def enviar(self, msg):
        if self.viva:
            self._salida.put((json.dumps(msg, separators=(',', ':')) + '\n')
                             .encode('utf-8'))

    def cerrar(self):
        if self.viva:
            self.viva = False
            self._salida.put(None)


def nombre_jugador(ident):
    return f'Jugador {ident + 1}'


class Avatar(Entity):
    """Muñeco que representa a otro jugador. Sin colisionador: no estorba
    ni al moverse ni al apuntar a los bloques."""

    def __init__(self, ident):
        super().__init__(parent=scene)
        tinte = COLORES_JUGADOR[ident % len(COLORES_JUGADOR)]
        self.cuerpo = Entity(parent=self, model='cube', color=tinte,
                             scale=(0.6, 1.3, 0.35), y=0.65)
        self.cabeza = Entity(parent=self, model='cube', y=1.55, scale=0.5,
                             color=color.hex('#f1c9a5'))
        for lado in (-0.11, 0.11):     # ojos, mirando hacia delante (+z)
            Entity(parent=self.cabeza, model='cube', color=color.black,
                   scale=(0.14, 0.14, 0.05), x=lado * 2, y=0.1, z=0.5)
        self.etiqueta = Text(parent=self, text=nombre_jugador(ident),
                             y=2.15, origin=(0, 0), scale=12,
                             billboard=True, color=tinte)
        self.objetivo = None           # [x, y, z, giro] recibido por red
        self.agachado = False
        self.visible = False           # hasta saber dónde está

    def mover_a(self, pos, agachado):
        primera = self.objetivo is None
        self.objetivo = pos
        self.agachado = bool(agachado)
        if primera:
            self.position = Vec3(*pos[:3])
            self.rotation_y = pos[3]
            self.visible = True

    def seguir(self):
        """Avanza suavemente hacia la última posición recibida."""
        if self.objetivo is None:
            return
        t = min(1, ursina_time.dt * 12)
        self.position = lerp(self.position, Vec3(*self.objetivo[:3]), t)
        giro = (self.objetivo[3] - self.rotation_y + 180) % 360 - 180
        self.rotation_y += giro * t
        alto = 1.0 if self.agachado else 1.3
        self.cuerpo.scale_y = lerp(self.cuerpo.scale_y, alto, t)
        self.cuerpo.y = self.cuerpo.scale_y / 2
        self.cabeza.y = self.cuerpo.scale_y + 0.25
        self.etiqueta.y = self.cuerpo.scale_y + 0.85


class Red:
    """Estado del multijugador. modo: None (solo), 'anfitrion' o 'invitado'.
    Toda la lógica del juego se ejecuta en el hilo principal (procesar());
    los hilos de red solo dejan eventos en self.cola."""

    def __init__(self):
        self.modo = None
        self.cola = queue.Queue()
        self.generacion = 0     # los eventos de una sesión anterior se ignoran
        self.servidor = None
        self.clientes = {}      # anfitrión: id -> Conexion
        self.anfitrion = None   # invitado: Conexion con el anfitrión
        self.conectando = False
        self.mi_id = 0
        self.codigo = None
        self.ip = None
        self.estado = ''        # último aviso para el panel de unirse
        self.avatares = {}      # id -> Avatar
        self._ultimo_envio = 0.0
        self._ultima_pos = None
        self.num_mundo = 0      # cambia cada vez que el anfitrión cambia de mundo
        self._siguiente_id = 0  # último número de jugador dado (anfitrión = 0)

    # --- Abrir y cerrar ---------------------------------------------------
    def abrir_lan(self):
        """Empieza a aceptar jugadores. Devuelve un texto de error o None."""
        if self.modo:
            return 'Ya estás en una partida multijugador'
        for desplazamiento in range(NUM_PUERTOS):
            servidor = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            if os.name != 'nt':
                # Para poder reabrir el mismo puerto (y dar el mismo código)
                # aunque la partida anterior se cerrase hace unos segundos.
                # En Windows esto dejaría a dos programas usar el mismo puerto.
                servidor.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                servidor.bind(('0.0.0.0', PUERTO_BASE + desplazamiento))
                servidor.listen()
                break
            except OSError:
                servidor.close()
        else:
            return 'No hay ningún puerto libre para abrir la partida'
        self.generacion += 1
        self.servidor = servidor
        self._siguiente_id = 0
        self.modo = 'anfitrion'
        self.mi_id = 0
        self.ip = ip_local()
        self.codigo = crear_codigo(self.ip, desplazamiento)
        threading.Thread(target=self._aceptar,
                         args=(servidor, self.generacion), daemon=True).start()
        self._cambio()
        return None

    def _aceptar(self, servidor, generacion):
        while True:
            try:
                sock, _ = servidor.accept()
            except OSError:
                return      # servidor cerrado
            self.cola.put((generacion, 'nuevo', None, sock))

    def unirse(self, codigo):
        """Intenta unirse a la partida del código. Devuelve error o None."""
        if self.modo == 'anfitrion':
            return 'Cierra antes tu mundo en LAN'
        if self.modo == 'invitado':
            return 'Ya estás conectado a una partida'
        destino = leer_codigo(codigo)
        if destino is None:
            return 'Ese código no es válido. Revisa que esté bien escrito'
        self.generacion += 1
        self.modo = 'invitado'
        self.conectando = True
        limpio = ''.join(codigo.upper().split()).replace('-', '')
        self.codigo = limpio[:4] + '-' + limpio[4:]
        self.estado = 'Conectando…'
        threading.Thread(target=self._conectar,
                         args=(destino, self.generacion), daemon=True).start()
        self._cambio()
        return None

    def _conectar(self, destino, generacion):
        try:
            sock = socket.create_connection(destino, timeout=5)
        except OSError:
            self.cola.put((generacion, 'fallo', None, None))
            return
        self.cola.put((generacion, 'conectado', None, sock))

    def salir(self, aviso=None):
        """Cierra la partida multijugador (como anfitrión o como invitado).
        El mundo se queda como está, para poder seguir jugando o guardarlo."""
        self.generacion += 1
        if self.servidor is not None:
            try:
                self.servidor.close()
            except OSError:
                pass
            self.servidor = None
        for conexion in self.clientes.values():
            conexion.enviar({'t': 'cerrar'})
            conexion.cerrar()
        self.clientes.clear()
        if self.anfitrion is not None:
            self.anfitrion.cerrar()
            self.anfitrion = None
        for avatar in self.avatares.values():
            destroy(avatar)
        self.avatares.clear()
        self.modo = None
        self.conectando = False
        self.codigo = None
        self.mi_id = 0
        self._ultima_pos = None
        if aviso:
            self.estado = aviso
            mostrar_mensaje(aviso, 3)
        self._cambio()

    # --- Avisar a los demás de lo que hago yo -----------------------------
    @property
    def activa(self):
        """¿Hay una partida en marcha con la que compartir cambios?"""
        return (self.modo == 'anfitrion'
                or (self.modo == 'invitado' and not self.conectando))

    def _difundir(self, msg, excepto=None):
        if self.modo == 'anfitrion':
            for ident, conexion in self.clientes.items():
                if ident != excepto:
                    conexion.enviar(msg)
        elif self.modo == 'invitado' and self.anfitrion is not None:
            self.anfitrion.enviar(msg)

    def aviso_poner(self, clave, tipo):
        if self.activa:
            self._difundir({'t': 'poner', 'p': list(clave), 'tipo': tipo,
                            'n': self.num_mundo})

    def aviso_quitar(self, clave):
        if self.activa:
            self._difundir({'t': 'quitar', 'p': list(clave),
                            'n': self.num_mundo})

    def aviso_mundo_nuevo(self):
        """El anfitrión ha cambiado de mundo: se lo manda entero a todos."""
        if self.modo == 'anfitrion':
            self.num_mundo += 1
            self._difundir({'t': 'mundo', 'n': self.num_mundo,
                            'bloques': datos_bloques()})

    def _mi_posicion(self):
        return [round(jugador.x, 2), round(jugador.y, 2), round(jugador.z, 2),
                round(jugador.rotation_y % 360, 1)]

    def _enviar_posicion(self):
        if not self.activa:
            return
        ahora = reloj.monotonic()
        if ahora - self._ultimo_envio < 1 / ENVIOS_POR_SEGUNDO:
            return
        pos = self._mi_posicion() + [jugador.agachado and jugador.enabled]
        if pos == self._ultima_pos and ahora - self._ultimo_envio < 1:
            return      # quieto: basta con repetirla de vez en cuando
        self._ultimo_envio = ahora
        self._ultima_pos = pos
        self._difundir({'t': 'pos', 'id': self.mi_id, 'p': pos[:4],
                        'a': pos[4]})

    # --- Bucle: cada fotograma --------------------------------------------
    def procesar(self):
        for _ in range(500):    # no atascar un fotograma si llegan muchos
            try:
                generacion, tipo, ident, dato = self.cola.get_nowait()
            except queue.Empty:
                break
            if generacion != self.generacion:
                if tipo in ('nuevo', 'conectado'):
                    dato.close()
                continue
            try:
                self._evento(tipo, ident, dato)
            except Exception as error:      # un mensaje raro no debe tumbar el juego
                print('Error de red:', repr(error))
        self._vigilar_conexiones()
        self._enviar_posicion()
        for avatar in self.avatares.values():
            avatar.seguir()

    def _vigilar_conexiones(self):
        """Si el otro equipo desaparece sin cerrar la conexión (se cae el
        wifi, se duerme el portátil) no llega ningún aviso: lo detectamos
        porque deja de mandar latidos."""
        ahora = reloj.monotonic()
        if self.modo == 'anfitrion':
            for conexion in list(self.clientes.values()):
                if ahora - conexion.ultimo > SIN_RESPUESTA:
                    conexion.cerrar()
                    self._evento('fin', conexion.id, None)
        elif self.modo == 'invitado' and self.anfitrion is not None:
            if ahora - self.anfitrion.ultimo > SIN_RESPUESTA:
                self.salir('Se ha perdido la conexión con el anfitrión')

    def _evento(self, tipo, ident, dato):
        if self.modo == 'anfitrion':
            if tipo == 'nuevo':
                self._nuevo_invitado(dato)
            elif tipo == 'msg' and ident in self.clientes:
                self._mensaje_de_invitado(ident, dato)
            elif tipo == 'fin' and ident in self.clientes:
                self.clientes.pop(ident).cerrar()
                self._quitar_avatar(ident)
                self._difundir({'t': 'sale', 'id': ident})
                mostrar_mensaje(f'{nombre_jugador(ident)} se ha ido')
                self._cambio()
        elif self.modo == 'invitado':
            if tipo == 'conectado':
                self.anfitrion = Conexion(dato, 0, self.cola, self.generacion)
            elif tipo == 'fallo':
                self.salir('No se pudo conectar. ¿Estáis en la misma red '
                           'y la partida sigue abierta?')
            elif tipo == 'msg':
                self._mensaje_del_anfitrion(dato)
            elif tipo == 'fin':
                if self.conectando:
                    self.salir('El anfitrión no ha aceptado la conexión')
                else:
                    self.salir('Se ha cerrado la conexión con el anfitrión')

    # --- Anfitrión ----------------------------------------------------------
    def _nuevo_invitado(self, sock):
        if len(self.clientes) >= MAX_INVITADOS:
            try:
                sock.sendall(b'{"t":"lleno"}\n')
            except OSError:
                pass
            sock.close()
            return
        # Los números no se reutilizan: así un aviso tardío de una conexión
        # vieja nunca puede confundirse con la de un jugador nuevo.
        self._siguiente_id += 1
        ident = self._siguiente_id
        conexion = Conexion(sock, ident, self.cola, self.generacion)
        jugadores = {'0': self._mi_posicion()}
        for otro, avatar in self.avatares.items():
            if avatar.objetivo is not None:
                jugadores[str(otro)] = avatar.objetivo
        conexion.enviar({'t': 'bienvenida', 'id': ident, 'n': self.num_mundo,
                         'bloques': datos_bloques(), 'jugadores': jugadores})
        self._difundir({'t': 'entra', 'id': ident})
        self.clientes[ident] = conexion
        self._crear_avatar(ident)
        mostrar_mensaje(f'{nombre_jugador(ident)} se ha unido')
        self._cambio()

    def _mensaje_de_invitado(self, ident, msg):
        # Los cambios de bloques se reenvían a TODOS, también a su autor: así
        # cada invitado los aplica en el mismo orden que el anfitrión (para él
        # suele ser repetir lo que ya hizo, sin efecto).
        t = msg.get('t')
        if t in ('poner', 'quitar') and msg.get('n') != self.num_mundo:
            return      # hecho en un mundo anterior: el invitado ya recibe el nuevo
        if t == 'poner':
            clave = leer_clave(msg.get('p'))
            tipo = msg.get('tipo')
            if clave is None or tipo not in TIPOS_BLOQUE:
                return
            if poner_bloque(clave, tipo) is not None:
                self._difundir({'t': 'poner', 'p': list(clave), 'tipo': tipo})
            else:
                # Ya había algo ahí: que el invitado vea lo que hay de verdad
                self._corregir(ident, clave)
        elif t == 'quitar':
            clave = leer_clave(msg.get('p'))
            if clave is None:
                return
            if quitar_en(clave):
                self._difundir({'t': 'quitar', 'p': list(clave)})
            else:
                self.clientes[ident].enviar({'t': 'quitar', 'p': list(clave)})
        elif t == 'pos':
            pos = leer_posicion(msg.get('p'))
            if pos is None:
                return
            agachado = bool(msg.get('a'))
            self._crear_avatar(ident).mover_a(pos, agachado)
            self._difundir({'t': 'pos', 'id': ident, 'p': pos, 'a': agachado},
                           excepto=ident)

    def _corregir(self, ident, clave):
        bloque = bloques.get(clave)
        if bloque is not None and ident in self.clientes:
            self.clientes[ident].enviar({'t': 'poner', 'p': list(clave),
                                         'tipo': bloque.tipo, 'forzar': True})

    # --- Invitado -----------------------------------------------------------
    def _mensaje_del_anfitrion(self, msg):
        t = msg.get('t')
        if t == 'bienvenida':
            if not isinstance(msg.get('bloques'), list):
                return
            self.mi_id = int(msg.get('id', 1))
            self.num_mundo = msg.get('n', 0)
            poner_bloques(msg['bloques'])
            colocar_jugador()
            jugadores = msg.get('jugadores')
            if isinstance(jugadores, dict):
                for texto_id, p in jugadores.items():
                    pos = leer_posicion(p)
                    if pos is not None and texto_id.isdigit() \
                            and int(texto_id) != self.mi_id:
                        self._crear_avatar(int(texto_id)).mover_a(pos, False)
            self.conectando = False
            self.estado = ''
            mostrar_mensaje(f'Te has unido a la partida como '
                            f'{nombre_jugador(self.mi_id)}', 3)
            if menu.abierto:
                menu.cerrar()
            self._cambio()
        elif t == 'lleno':
            self.salir('La partida está llena')
        elif t == 'cerrar':
            self.salir('El anfitrión ha cerrado la partida')
        elif self.conectando:
            return      # hasta la bienvenida no hay mundo compartido
        elif t == 'mundo':
            if isinstance(msg.get('bloques'), list):
                self.num_mundo = msg.get('n', 0)
                poner_bloques(msg['bloques'])
                colocar_jugador()
                mostrar_mensaje('El anfitrión ha cambiado de mundo')
        elif t == 'poner':
            clave = leer_clave(msg.get('p'))
            tipo = msg.get('tipo')
            if clave is None or tipo not in TIPOS_BLOQUE:
                return
            if msg.get('forzar'):
                quitar_en(clave)
            poner_bloque(clave, tipo)
        elif t == 'quitar':
            clave = leer_clave(msg.get('p'))
            if clave is not None:
                quitar_en(clave)
        elif t == 'pos':
            pos = leer_posicion(msg.get('p'))
            ident = msg.get('id')
            if pos is not None and isinstance(ident, int) and ident != self.mi_id:
                self._crear_avatar(ident).mover_a(pos, bool(msg.get('a')))
        elif t == 'entra':
            ident = msg.get('id')
            if isinstance(ident, int) and ident != self.mi_id:
                self._crear_avatar(ident)
                mostrar_mensaje(f'{nombre_jugador(ident)} se ha unido')
                self._cambio()
        elif t == 'sale':
            ident = msg.get('id')
            if isinstance(ident, int):
                self._quitar_avatar(ident)
                mostrar_mensaje(f'{nombre_jugador(ident)} se ha ido')
                self._cambio()

    # --- Muñecos y avisos ---------------------------------------------------
    def _crear_avatar(self, ident):
        if ident not in self.avatares:
            self.avatares[ident] = Avatar(ident)
        return self.avatares[ident]

    def _quitar_avatar(self, ident):
        avatar = self.avatares.pop(ident, None)
        if avatar is not None:
            destroy(avatar)

    @property
    def num_jugadores(self):
        return len(self.avatares) + 1

    def _cambio(self):
        """El estado ha cambiado: actualizar el rótulo y el menú."""
        if self.modo == 'anfitrion':
            texto = f'LAN abierta · código {self.codigo} · ' \
                    f'{self.num_jugadores} jugador(es)'
        elif self.modo == 'invitado' and self.conectando:
            texto = f'Conectando a {self.codigo}…'
        elif self.modo == 'invitado':
            texto = f'Multijugador · eres {nombre_jugador(self.mi_id)} · ' \
                    f'{self.num_jugadores} jugador(es)'
        else:
            texto = ''
        rotulo_red.text = texto
        if menu.abierto:
            menu.refrescar_red()


rotulo_red = Text(text='', position=window.top_left + Vec3(0.02, -0.06, 0),
                  scale=0.8, color=color.hex('#ffe680'))
red = Red()


# --------------------------------------------------------------------------
# Menú de pausa (Esc)
# --------------------------------------------------------------------------
COLOR_BOTON = color.hex('#3c6e47')
COLOR_BOTON_GRIS = color.hex('#555a60')
COLOR_BOTON_PELIGRO = color.hex('#a8452f')

TEXTO_CONTROLES = (
    'W A S D            moverse\n'
    'Ratón              mirar\n'
    'Espacio            saltar\n'
    'Shift              agacharse\n'
    'Clic izquierdo     quitar bloque\n'
    'Clic derecho       poner bloque\n'
    '1 - 6 / rueda      elegir bloque\n'
    'R                  mundo nuevo (anfitrión)\n'
    'Esc                menú\n'
    'Shift + Q          salir del juego'
)


def boton(parent, texto, y, accion, x=0, ancho=0.42, alto=0.075,
          tinte=COLOR_BOTON):
    b = Button(parent=parent, text=texto, x=x, y=y, scale=(ancho, alto),
               color=tinte, on_click=accion)
    b.highlight_color = tinte.tint(.2)
    return b


def pintar_boton(b, tinte):
    b.color = tinte
    b.highlight_color = tinte.tint(.2)


class Menu(Entity):
    def __init__(self):
        super().__init__(parent=camera.ui, enabled=False)
        # Fondo oscuro sobre el juego y panel central
        Entity(parent=self, model='quad', scale=(4, 2),
               color=color.rgba(0, 0, 0, .45), z=0.2)
        Entity(parent=self, model='quad', scale=(0.95, 0.78), y=-0.02,
               color=color.rgba(0.08, 0.09, 0.11, .9), z=0.1)

        # --- Panel principal
        self.principal = Entity(parent=self)
        Text(parent=self.principal, text='PAUSA', origin=(0, 0), y=0.28,
             scale=2.2, color=color.white)
        boton(self.principal, 'Volver al juego', 0.16, self.cerrar)
        boton(self.principal, 'Controles', 0.07,
              lambda: self.mostrar(self.controles))
        boton(self.principal, 'Mundos guardados', -0.02,
              lambda: self.mostrar(self.mundos))
        boton(self.principal, 'Abrir mundo en LAN', -0.11,
              lambda: self.mostrar(self.lan))
        boton(self.principal, 'Acceder a multijugador', -0.20,
              lambda: self.mostrar(self.unirse))

        # --- Panel de controles
        self.controles = Entity(parent=self)
        Text(parent=self.controles, text='CONTROLES', origin=(0, 0), y=0.28,
             scale=1.8, color=color.white)
        Text(parent=self.controles, text=TEXTO_CONTROLES, origin=(0, 0),
             y=0.0, scale=1.0, color=color.rgba(1, 1, 1, .92),
             font='VeraMono.ttf')
        boton(self.controles, 'Atrás', -0.31, self.atras, ancho=0.25)

        # --- Panel de mundos guardados
        self.mundos = Entity(parent=self)
        Text(parent=self.mundos, text='MUNDOS GUARDADOS', origin=(0, 0),
             y=0.28, scale=1.8, color=color.white)
        self.ranuras = []
        for i in range(NUM_RANURAS):
            n = i + 1
            y = 0.11 - i * 0.12
            info = Text(parent=self.mundos, x=-0.43, y=y, origin=(-0.5, 0),
                        scale=0.95, color=color.white)
            b_guardar = boton(self.mundos, 'Guardar', y, None, x=0.21,
                              ancho=0.2, alto=0.065)
            b_cargar = boton(self.mundos, 'Cargar', y, None, x=0.36,
                             ancho=0.13, alto=0.065)
            b_guardar.on_click = lambda n=n: self.pulsar_guardar(n)
            b_cargar.on_click = lambda n=n: self.pulsar_cargar(n)
            self.ranuras.append((info, b_guardar, b_cargar))
        boton(self.mundos, 'Atrás', -0.31, self.atras, ancho=0.25)

        # --- Panel "Abrir mundo en LAN"
        self.lan = Entity(parent=self)
        Text(parent=self.lan, text='ABRIR MUNDO EN LAN', origin=(0, 0),
             y=0.28, scale=1.8, color=color.white)
        self.lan_info = Text(parent=self.lan, origin=(0, 0), y=0.15,
                             scale=1.0, color=color.rgba(1, 1, 1, .9))
        self.lan_codigo = Text(parent=self.lan, origin=(0, 0), y=0.04,
                               scale=3.2, color=color.hex('#ffe680'),
                               font='VeraMono.ttf')
        self.lan_detalle = Text(parent=self.lan, origin=(0, 0), y=-0.06,
                                scale=0.9, color=color.rgba(1, 1, 1, .75))
        self.b_abrir = boton(self.lan, 'ABRIR', -0.17, self.pulsar_abrir_lan,
                             ancho=0.3)
        boton(self.lan, 'Atrás', -0.31, self.atras, ancho=0.25)

        # --- Panel "Acceder a multijugador"
        self.unirse = Entity(parent=self)
        Text(parent=self.unirse, text='ACCEDER A MULTIJUGADOR', origin=(0, 0),
             y=0.28, scale=1.8, color=color.white)
        self.unirse_info = Text(parent=self.unirse, origin=(0, 0), y=0.17,
                                scale=1.0, color=color.rgba(1, 1, 1, .9))
        self.campo_codigo = InputField(
            parent=self.unirse, y=0.07, character_limit=9,
            limit_content_to=ALFABETO + ALFABETO.lower() + '-oOiIlL')
        self.campo_codigo.scale_x = 0.36
        self.campo_codigo.submit_on = 'enter'
        self.campo_codigo.on_submit = self.pulsar_unirse
        self.b_unirse = boton(self.unirse, 'Unirse', -0.04,
                              self.pulsar_unirse, ancho=0.3)
        self.unirse_estado = Text(parent=self.unirse, origin=(0, 0), y=-0.15,
                                  scale=0.95, color=color.hex('#ffb3a0'))
        boton(self.unirse, 'Atrás', -0.31, self.atras, ancho=0.25)

        self.paneles = (self.principal, self.controles, self.mundos,
                        self.lan, self.unirse)
        self.confirmar = None      # ranura pendiente de confirmar sobrescritura

    # --- Abrir / cerrar
    @property
    def abierto(self):
        return self.enabled

    def abrir(self):
        self.enabled = True
        self.mostrar(self.principal)
        capturar_raton(False)
        jugador.cursor.enabled = False
        barra.enabled = False

    def cerrar(self):
        global _menu_cerrado_en
        self.enabled = False
        jugador.cursor.enabled = True
        barra.enabled = True
        _menu_cerrado_en = reloj.monotonic()
        capturar_raton(True)

    def mostrar(self, panel):
        for p in self.paneles:
            p.enabled = p is panel
        self.confirmar = None
        if panel is self.mundos:
            self.refrescar_ranuras()
        if panel is self.unirse:
            red.estado = ''
        self.campo_codigo.active = panel is self.unirse and red.modo is None
        self.refrescar_red()

    # --- Multijugador
    def refrescar_red(self):
        if self.lan.enabled:
            self._refrescar_lan()
        if self.unirse.enabled:
            self._refrescar_unirse()

    def _refrescar_lan(self):
        if red.modo == 'anfitrion':
            self.lan_info.text = ('Tu mundo está abierto. Diles este código '
                                  'a quienes quieran unirse:')
            self.lan_codigo.text = red.codigo
            aviso = ''
            if red.ip.startswith('127.'):
                aviso = '\n¡Ojo! No se ha encontrado ninguna red: solo ' \
                        'funcionará en este mismo equipo.'
            self.lan_detalle.text = (f'Jugadores en la partida: '
                                     f'{red.num_jugadores}{aviso}')
            self.b_abrir.text = 'Cerrar LAN'
            self.b_abrir.disabled = False
            pintar_boton(self.b_abrir, COLOR_BOTON_PELIGRO)
        elif red.modo == 'invitado':
            self.lan_info.text = ('Estás jugando en el mundo de otra persona.\n'
                                  'Desconéctate para abrir el tuyo.')
            self.lan_codigo.text = ''
            self.lan_detalle.text = ''
            self.b_abrir.text = 'ABRIR'
            self.b_abrir.disabled = True
            pintar_boton(self.b_abrir, COLOR_BOTON_GRIS)
        else:
            self.lan_info.text = ('Abre tu mundo para que otras personas de tu '
                                  'misma red\n(wifi o cable) puedan unirse '
                                  'con un código.')
            self.lan_codigo.text = ''
            self.lan_detalle.text = ''
            self.b_abrir.text = 'ABRIR'
            self.b_abrir.disabled = False
            pintar_boton(self.b_abrir, COLOR_BOTON)

    def _refrescar_unirse(self):
        if red.modo == 'invitado' and red.conectando:
            self.unirse_info.text = f'Conectando a la partida {red.codigo}…'
            self.b_unirse.text = 'Cancelar'
            pintar_boton(self.b_unirse, COLOR_BOTON_PELIGRO)
            self.b_unirse.disabled = False
        elif red.modo == 'invitado':
            self.unirse_info.text = (f'Estás conectado a {red.codigo} como '
                                     f'{nombre_jugador(red.mi_id)}.')
            self.b_unirse.text = 'Desconectar'
            pintar_boton(self.b_unirse, COLOR_BOTON_PELIGRO)
            self.b_unirse.disabled = False
        elif red.modo == 'anfitrion':
            self.unirse_info.text = ('Tu mundo está abierto en LAN.\n'
                                     'Ciérralo para unirte a otra partida.')
            self.b_unirse.text = 'Unirse'
            pintar_boton(self.b_unirse, COLOR_BOTON_GRIS)
            self.b_unirse.disabled = True
        else:
            self.unirse_info.text = ('Escribe el código de la partida. Tu mundo '
                                     'actual se\ncambiará por el del anfitrión '
                                     '(guárdalo antes si quieres).')
            self.b_unirse.text = 'Unirse'
            pintar_boton(self.b_unirse, COLOR_BOTON)
            self.b_unirse.disabled = False
        antes = self.campo_codigo.enabled
        self.campo_codigo.enabled = red.modo is None
        if red.modo is None and not antes:
            self.campo_codigo.active = True     # tras un fallo o al cancelar
        self.unirse_estado.text = red.estado

    def pulsar_abrir_lan(self):
        if red.modo == 'anfitrion':
            red.salir()
            mostrar_mensaje('Has cerrado tu mundo en LAN')
            return
        error = red.abrir_lan()
        if error:
            mostrar_mensaje(error)
        else:
            mostrar_mensaje(f'Mundo abierto en LAN · código {red.codigo}', 3)

    def pulsar_unirse(self):
        if red.modo == 'invitado':
            red.salir('Te has desconectado de la partida')
            return
        error = red.unirse(self.campo_codigo.text)
        if error:
            red.estado = error
            self.refrescar_red()
            # InputField quita el foco justo después de Enter: devolvérselo
            # para poder corregir el código sin tener que hacer clic.
            invoke(self._enfocar_campo, delay=.01)

    def _enfocar_campo(self):
        self.campo_codigo.active = self.unirse.enabled and red.modo is None

    def atras(self):
        """Esc o 'Atrás': de un subpanel al principal; del principal, al juego."""
        if self.principal.enabled:
            self.cerrar()
        else:
            self.mostrar(self.principal)

    # --- Ranuras de guardado
    def refrescar_ranuras(self):
        for i, (info, b_guardar, b_cargar) in enumerate(self.ranuras):
            n = i + 1
            datos = leer_ranura(n)
            if datos is None:
                info.text = f'Mundo {n}:  vacío'
                b_cargar.disabled = True
                pintar_boton(b_cargar, COLOR_BOTON_GRIS)
            else:
                fecha = datos.get('fecha', '¿?')
                info.text = (f'Mundo {n}:  {len(datos["bloques"])} bloques\n'
                             f'{fecha}')
                b_cargar.disabled = False
                pintar_boton(b_cargar, COLOR_BOTON)
            if self.confirmar == n:
                b_guardar.text = '¿Sobrescribir?'
                pintar_boton(b_guardar, COLOR_BOTON_PELIGRO)
            else:
                b_guardar.text = 'Guardar'
                pintar_boton(b_guardar, COLOR_BOTON)

    def pulsar_guardar(self, n):
        # Si la ranura ya tiene un mundo, pedir un segundo clic para confirmar
        if leer_ranura(n) is not None and self.confirmar != n:
            self.confirmar = n
        else:
            guardar_mundo(n)
            self.confirmar = None
        self.refrescar_ranuras()

    def pulsar_cargar(self, n):
        if red.modo == 'invitado':
            mostrar_mensaje('No puedes cargar un mundo en la partida de otra '
                            'persona')
            return
        if cargar_mundo(n):
            red.aviso_mundo_nuevo()
            self.cerrar()


menu = Menu()
_menu_cerrado_en = 0.0      # para ignorar el clic que cierra el menú


def input(tecla):
    # Con el menú abierto, el teclado solo sirve para volver atrás
    if menu.abierto:
        if tecla == 'escape':
            menu.atras()
        return

    if tecla == 'escape':
        menu.abrir()
        return

    # Shift + Q: salir. (El botón de salida de Ursina queda desactivado con
    # ventana con bordes, así que lo hacemos nosotros.)
    if tecla == 'q' and jugador.agachado:
        application.quit()
        return

    # El clic que pulsó "Volver al juego" / "Cargar" no debe quitar un bloque
    if 'mouse' in tecla and reloj.monotonic() - _menu_cerrado_en < 0.25:
        return

    # Un clic con el ratón liberado vuelve a capturarlo
    if tecla == 'left mouse down' and not raton_capturado:
        capturar_raton(True)
        return

    # Seleccionar bloque
    if tecla in [str(n) for n in range(1, len(NOMBRES_BLOQUE) + 1)]:
        barra.seleccionar(int(tecla) - 1)
    elif tecla == 'scroll up':
        barra.seleccionar(barra.seleccionado - 1)
    elif tecla == 'scroll down':
        barra.seleccionar(barra.seleccionado + 1)

    # Poner / quitar bloques (solo si el ratón está capturado)
    elif tecla in ('left mouse down', 'right mouse down') and raton_capturado:
        impacto = bloque_apuntado()
        if impacto is None:
            return
        objetivo = impacto.entity
        if tecla == 'left mouse down':
            clave = objetivo.clave()
            quitar_bloque(objetivo)
            red.aviso_quitar(clave)
            return
        nueva = objetivo.position + Vec3(*(round(v) for v in impacto.world_normal))
        # No dejar poner un bloque donde está el jugador
        # (un bloque con clave y ocupa el espacio de y-1 a y)
        hueco = (round(jugador.x), round(jugador.z))
        nx, ny, nz = (round(v) for v in nueva)
        if (nx, nz) == hueco and ny in (round(jugador.y) + 1, round(jugador.y) + 2):
            return
        puesto = poner_bloque(nueva, barra.tipo)
        if puesto is not None:
            red.aviso_poner(puesto.clave(), puesto.tipo)

    # Mundo nuevo
    elif tecla == 'r':
        if red.modo == 'invitado':
            mostrar_mensaje('Solo el anfitrión puede crear un mundo nuevo')
            return
        generar_mundo()
        red.aviso_mundo_nuevo()
        mostrar_mensaje('Mundo nuevo generado')


def update():
    red.procesar()          # la red sigue funcionando aunque el menú esté abierto
    if menu.abierto:
        return
    girar_camara()
    resaltar_apuntado()

    # Si te caes del mundo, vuelves al centro
    if jugador.y < -15:
        colocar_jugador()
        mostrar_mensaje('¡Te has caído! Vuelves al centro')


migrar_guardado_antiguo()
generar_mundo()
capturar_raton(True)
mostrar_mensaje('¡Bienvenido! Construye lo que quieras', 3)
app.run()
