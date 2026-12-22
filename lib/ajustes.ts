import { useCallback, useEffect, useState } from 'react'
import { supabase } from './supabase'

// ── Qué funciones se pueden apagar, y cuáles no ───────────────
//
// Nace de una necesidad de diagnóstico (Felipe, 21-12-2026): cuando se
// sospecha que una función está tumbando los teléfonos, hay que poder apagarla
// SOLA y correr una jornada sin ella. Si no, cada falla se investiga con cinco
// variables encendidas a la vez y nunca se sabe cuál fue.
//
// Acá solo están las funciones que agregamos ENCIMA de lo esencial. Lo que no
// tiene interruptor, a propósito: las banderas que pone el director, el aviso
// de sin contacto y la bandera a cuadros. Esas son para lo que existe la app
// —avisarle al piloto— y apagarlas no debería ser posible ni por error.
//
// Todo se decide en el PANEL: los teléfonos solo muestran lo que les llega.
// Por eso un switch surte efecto en el acto, sin recargar ningún teléfono, y
// por eso apagar algo significa que el panel deja de calcularlo y de mandarlo.

export interface AjustesEvento {
  /** Amarilla automática en el sector de un auto detenido en pista. */
  amarillaAuto: boolean
  /** Bandera azul automática al piloto que está por ser doblado. */
  azulAuto: boolean
  /** Posición en carrera y vueltas en la pantalla del piloto. */
  posiciones: boolean
  /** Diferencia de tiempo con el de adelante y el de atrás. */
  diferencias: boolean
  /** Punto en la pizarra marcando dónde hay un auto detenido. */
  autosDetenidos: boolean
}

/** Todo encendido. Un evento sin ajustes guardados se comporta como siempre. */
export const AJUSTES_POR_DEFECTO: AjustesEvento = {
  amarillaAuto:   true,
  azulAuto:       true,
  posiciones:     true,
  diferencias:    true,
  autosDetenidos: true,
}

/** Para dibujar la lista sin repetir textos en el panel. */
export const FUNCIONES: { clave: keyof AjustesEvento; nombre: string; detalle: string }[] = [
  { clave: 'amarillaAuto',   nombre: 'Amarilla automática',
    detalle: 'Pone amarilla en el sector donde un auto lleva 5 s detenido en pista. Apagada, las amarillas las pone el director a mano.' },
  { clave: 'azulAuto',       nombre: 'Bandera azul automática',
    detalle: 'Avisa al piloto que lo están por doblar. Apagada, nadie recibe azul.' },
  { clave: 'posiciones',     nombre: 'Posición y vueltas',
    detalle: 'El piloto ve su posición en su categoría y las vueltas completadas.' },
  { clave: 'diferencias',    nombre: 'Diferencias con adelante y atrás',
    detalle: 'Los segundos contra el auto de adelante y el de atrás, con su flecha de tendencia.' },
  { clave: 'autosDetenidos', nombre: 'Autos detenidos en la pizarra',
    detalle: 'Marca con un punto dónde hay un auto detenido en pista, con cualquier bandera.' },
]

const normalizar = (crudo: unknown): AjustesEvento => {
  const a = (crudo ?? {}) as Partial<AjustesEvento>
  return {
    amarillaAuto:   a.amarillaAuto   !== false,
    azulAuto:       a.azulAuto       !== false,
    posiciones:     a.posiciones     !== false,
    diferencias:    a.diferencias    !== false,
    autosDetenidos: a.autosDetenidos !== false,
  }
}

/**
 * Lee los ajustes de la fecha y los mantiene al día.
 *
 * Con tiempo real y además una relectura cada 15 s: si un panel apaga una
 * función, el otro tiene que enterarse, y no puede depender de que el canal
 * esté vivo. Mientras no se sepa nada, se devuelven los valores por defecto
 * —todo encendido—, que es como se comportaba la app antes de que esto
 * existiera. Un fallo de lectura nunca apaga una función.
 */
export function useAjustesEvento(fechaId: string | null) {
  const [ajustes, setAjustes] = useState<AjustesEvento>(AJUSTES_POR_DEFECTO)
  const [faltaMigracion, setFaltaMigracion] = useState(false)

  // Un hook que lee de la base necesariamente escribe estado desde el efecto;
  // es el mismo patrón que el resto de los lectores de este proyecto.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!fechaId) { setAjustes(AJUSTES_POR_DEFECTO); return }
    let vivo = true
    const leer = async () => {
      const { data, error } = await supabase
        .from('fechas_evento').select('ajustes').eq('id', fechaId).maybeSingle()
      if (!vivo) return
      if (error) {
        // Columna sin migrar: se avisa y se sigue con todo encendido
        if (/ajustes/i.test(error.message)) setFaltaMigracion(true)
        return
      }
      setFaltaMigracion(false)
      setAjustes(normalizar((data as { ajustes?: unknown } | null)?.ajustes))
    }
    leer()
    const reloj = setInterval(leer, 15_000)
    const ch = supabase
      .channel(`ajustes-${fechaId}`)
      .on('postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'fechas_evento', filter: `id=eq.${fechaId}` },
          leer)
      .subscribe()
    return () => { vivo = false; clearInterval(reloj); supabase.removeChannel(ch) }
  }, [fechaId])
  /* eslint-enable react-hooks/set-state-in-effect */

  const guardar = useCallback(async (nuevos: AjustesEvento) => {
    if (!fechaId) return { error: 'sin evento' }
    setAjustes(nuevos)   // la pantalla responde al instante
    const { error } = await supabase
      .from('fechas_evento').update({ ajustes: nuevos }).eq('id', fechaId)
    return { error: error?.message }
  }, [fechaId])

  return { ajustes, guardar, faltaMigracion }
}
