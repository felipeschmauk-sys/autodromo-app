import { supabase } from './supabase'

// ── Transporte de posiciones en vivo (Realtime broadcast) ─────
//
// Hasta ahora la única fuente de posiciones era la tabla `ubicaciones_piloto`,
// que el teléfono escribe cada 3 s. Para el semáforo de "en pista / boxes" eso
// alcanza, pero para calcular la diferencia de tiempo contra el auto de
// adelante no: 3 segundos de atraso son ~110 metros a velocidad de carrera.
//
// Broadcast resuelve las dos cosas a la vez:
//  - Es efímero: no escribe una fila por mensaje, así que se puede mandar a
//    1 Hz sin llenar la base ni gastar escrituras.
//  - Va directo por el socket ya abierto, sin pasar por Postgres.
//
// La escritura cada 3 s se mantiene aparte: es el registro histórico y el
// respaldo si un teléfono no logra abrir el canal.
//
// Quién habla con quién:
//   piloto  --(pos, 1 Hz)-->  canal de la fecha  -->  panel
// El panel es el único que conoce la clasificación completa, así que es quien
// puede resolver quién va adelante y quién atrás. El camino de vuelta (gaps y
// bandera azul hacia cada piloto) se agrega en el paso siguiente.

/** Lo que cada teléfono manda de sí mismo, 1 vez por segundo. */
export interface PosicionViva {
  pid: string      // piloto
  t: number        // instante en hora de SERVIDOR (ms), ya corregido el desfase
  lat: number
  lng: number
  /** Metros recorridos sobre el trazado desde su punto 0 (proyección continua) */
  d: number | null
  /** Progreso 0..1 de la vuelta con la meta como origen */
  p: number | null
  /** Velocidad en m/s, para poder extrapolar mientras no llega el próximo dato */
  v: number | null
  /**
   * Vueltas de carrera completadas, o **null cuando el teléfono todavía no
   * sabe cuándo largaron** y por lo tanto no puede dar un número que sea
   * comparable con el de los demás. Ver `vueltasComparables` en lib/carrera.ts:
   * adivinar acá le costó una bandera azul al segundo de la carrera.
   */
  vu: number | null
  /** true = dentro de la geocerca de pista */
  pista: boolean | null
  /**
   * Lo que este teléfono está MOSTRANDO en pantalla ahora mismo: la bandera ya
   * resuelta por su jerarquía (cuadros > roja > personal > azul > sector >
   * global). No es lo que el panel cree que debería ver, es lo que ve.
   */
  bd?: string | null
  /** Batería 0..100, o null si el aparato no la informa */
  bat?: number | null
  /** false = la app dejó de estar al frente (llamada entrante, otra app) */
  foco?: boolean | null
}

const canalFecha = (fechaId: string) => `pos-${fechaId}`

/**
 * Abre el canal para PUBLICAR la posición propia.
 * Devuelve la función de envío y la de cierre.
 */
export function abrirEmisorPosiciones(fechaId: string) {
  const canal = supabase.channel(canalFecha(fechaId), {
    config: { broadcast: { self: false, ack: false } },
  })
  let listo = false
  canal.subscribe((estado) => { listo = estado === 'SUBSCRIBED' })

  return {
    enviar(pos: PosicionViva) {
      if (!listo) return
      // Fire and forget: si el canal se cayó, la escritura cada 3 s sigue
      // siendo el respaldo. Nunca debe romper el GPS del piloto.
      canal.send({ type: 'broadcast', event: 'pos', payload: pos }).catch(() => {})
    },
    cerrar() { supabase.removeChannel(canal) },
  }
}

/** Se suscribe a las posiciones de todos los pilotos de la fecha. */
export function suscribirPosiciones(fechaId: string, alRecibir: (pos: PosicionViva) => void) {
  const canal = supabase
    .channel(canalFecha(fechaId), { config: { broadcast: { self: false } } })
    .on('broadcast', { event: 'pos' }, ({ payload }) => {
      const p = payload as PosicionViva
      if (p && typeof p.pid === 'string') alRecibir(p)
    })
    .subscribe()

  return () => { supabase.removeChannel(canal) }
}

// ── Camino de vuelta: el panel reparte los gaps ───────────────
//
// El panel es el único que conoce la clasificación completa, así que es quien
// resuelve quién va adelante y quién atrás de cada piloto. El admin NO necesita
// ver estos números —su vista actual le alcanza—, solo los calcula y los emite.
//
// Va UN mensaje por segundo con el estado de todos, no uno por piloto: así el
// costo no crece con la cantidad de autos en pista.

export interface GapsPiloto {
  /**
   * Posición dentro de SU categoría. En carrera, por orden de carrera; en
   * entrenamiento y clasificación, por mejor vuelta. null = sin categoría
   * asignada o todavía sin tiempo marcado → en pantalla se muestra "--".
   */
  pos: number | null
  /** Vueltas de carrera completadas. null = el evento tiene apagada la función
   *  de posición y vueltas (ver lib/ajustes.ts), no que no se sepan. */
  vu: number | null
  /** Segundos hasta el competidor de adelante (positivo). null = va puntero */
  ad: number | null
  /** Segundos hasta el competidor de atrás (negativo). null = va último */
  at: number | null
  /** Bandera azul activa: lo están por doblar */
  azul: boolean
  /** Quién lo está doblando, cuando hay azul. Para poder nombrarlo */
  azulDe?: string | null
  /**
   * Ya cruzó su meta final: el dato queda congelado con la diferencia con la
   * que terminó. La carrera termina cuando cruza el primero, pero cada piloto
   * sigue girando hasta pasar por meta, y ahí se le congela lo suyo.
   */
  fin?: boolean
}

/** Un auto detenido en pista, para marcarlo en la pantalla de los demás. */
export interface AutoDetenido {
  pid: string
  lat: number
  lng: number
}

export interface EstadoCarreraViva {
  t: number
  pilotos: Record<string, GapsPiloto>
  /**
   * Autos detenidos en pista. Con bandera roja la advertencia de sector queda
   * tapada —la roja se impone sobre todo—, así que el auto detenido se vuelve
   * invisible justo cuando más importa saber dónde está. Viaja la posición, no
   * el sector: basta con ver el punto para saber dónde tener cuidado.
   */
  det?: AutoDetenido[]
  /**
   * Alguien ya cruzó su meta final. NO es la bandera a cuadros de este piloto
   * —esa es `fin` en su propio GapsPiloto—: es el aviso de que la carrera está
   * terminando y de que su próxima pasada por meta es la última. Va aparte
   * justo por eso: el que viene a mitad de circuito sigue corriendo y no puede
   * ver la cuadros en toda la pantalla.
   */
  alguienTermino?: boolean
}

const canalEstado = (fechaId: string) => `estado-${fechaId}`

/** Panel: abre el canal para repartir el estado de carrera. */
export function abrirEmisorEstado(fechaId: string) {
  const canal = supabase.channel(canalEstado(fechaId), {
    config: { broadcast: { self: false, ack: false } },
  })
  let listo = false
  canal.subscribe((e) => { listo = e === 'SUBSCRIBED' })
  return {
    enviar(estado: EstadoCarreraViva) {
      if (!listo) return
      canal.send({ type: 'broadcast', event: 'estado', payload: estado }).catch(() => {})
    },
    cerrar() { supabase.removeChannel(canal) },
  }
}

/** Piloto: escucha el estado de carrera y se queda con lo suyo. */
export function suscribirEstado(fechaId: string, alRecibir: (e: EstadoCarreraViva) => void) {
  const canal = supabase
    .channel(canalEstado(fechaId), { config: { broadcast: { self: false } } })
    .on('broadcast', { event: 'estado' }, ({ payload }) => {
      const e = payload as EstadoCarreraViva
      if (e && e.pilotos) alRecibir(e)
    })
    .subscribe()
  return () => { supabase.removeChannel(canal) }
}
