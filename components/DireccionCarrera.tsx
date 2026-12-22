"use client";

/**
 * DireccionCarrera.tsx — components/DireccionCarrera.tsx
 *
 * Mapa del circuito con pilotos en tiempo real (Leaflet) + auto-amarilla.
 * Los controles de banderas viven en el panel derecho del admin
 * (app/admin/page.tsx), no en este componente.
 */

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { supabase } from "@/lib/supabase";
import { getTrazadoActivo, sectorContienePunto, DETENIDO_KMH, REANUDA_KMH, DETENIDO_MS, type Coordenada } from "@/lib/gps";
import { registrarLog } from "@/lib/log";

const LeafletAdminMap = dynamic(() => import("@/components/LeafletAdminMap"), { ssr: false });

// ── Tipos ──────────────────────────────────────────────────────────────────────

interface SectorInfo {
  id: string;
  nombre: string;
  orden: number;
  punto_inicio: number;
  punto_fin: number;
  bandera: string;
  /** Piloto por el que el sistema puso esta amarilla. null = la puso el
   *  director a mano, y entonces el automático no la toca. */
  auto_amarilla_piloto_id: string | null;
  /** Piloto cuya parada actual ya NO levanta amarilla acá, porque el director
   *  forzó la verde sobre ella. Se suelta cuando el auto se mueve. */
  auto_amarilla_silenciado_piloto_id: string | null;
}

interface PilotoEnPista {
  piloto_id: string;
  nombre: string;
  lat: number | null;
  lng: number | null;
  velocidad: number;
  dentro_geocerca: boolean | null;
  dentro_recinto: boolean | null;
  ultima_actualizacion: Date | null;
  offline: boolean;
  color: string;
  bandera_piloto: string | null;
}

type SessionType = "racing" | "track_day" | "entrenamiento";

// ── Helpers de color de bandera global ────────────────────────────────────────
// Nota: el Safety Car se señaliza con amarillo (igual que las banderas), no naranjo.

function globalFlagChip(bandera: string) {
  switch (bandera) {
    case "verde":      return { label: "Pista libre", cls: "bg-green-950  text-green-400  border-green-800" };
    case "roja":       return { label: "Roja",        cls: "bg-red-950    text-red-400    border-red-800    animate-pulse" };
    case "safety_car": return { label: "Safety Car",  cls: "bg-yellow-950 text-yellow-400 border-yellow-800 animate-pulse" };
    case "amarilla":   return { label: "Amarilla",    cls: "bg-yellow-950 text-yellow-400 border-yellow-800" };
    case "cuadros":    return { label: "Cuadros",     cls: "bg-gray-800   text-white       border-gray-600" };
    default:           return { label: bandera,       cls: "bg-gray-800   text-gray-400   border-gray-700" };
  }
}

const COLORES = [
  "#60a5fa", "#f59e0b", "#34d399", "#f472b6",
  "#a78bfa", "#fb923c", "#22d3ee", "#4ade80",
];

// ── Componente principal ───────────────────────────────────────────────────────

interface DireccionCarreraProps {
  fechaId?: string | null;
  mapHeight?: number;
  /** Diferencia con el auto de adelante, por piloto. La misma que ve él. */
  gaps?: Record<string, { ad: number | null; tend: number }>;
  /** ID del circuito activo para este evento. Cuando se provee, lee trazado
   *  directamente de la tabla `circuitos` en lugar de la tabla global `trazado_pista`.
   *  Cambiar este prop dispara un re-fetch inmediato sin depender de Realtime. */
  circuitoId?: string | null;
  /** Switch del evento. En false el panel no pone amarillas automáticas y las
   *  pone el director a mano. Ver lib/ajustes.ts: existe para poder correr una
   *  jornada sin esta función y ver si un problema desaparece con ella. */
  amarillaAuto?: boolean;
}

export default function DireccionCarrera({ fechaId, mapHeight = 320, circuitoId, gaps, amarillaAuto = true }: DireccionCarreraProps = {}) {
  const [trazado,     setTrazado]     = useState<Coordenada[]>([]);
  const [pilotos,     setPilotos]     = useState<Map<string, PilotoEnPista>>(new Map());
  const [bandera,     setBandera]     = useState("verde");
  const [sectores,    setSectores]    = useState<SectorInfo[]>([]);
  const [sessionType, setSessionType] = useState<SessionType>("racing");
  const [faltaMigracion, setFaltaMigracion] = useState(false);

  // Refs para evitar closures stale en callbacks de Supabase
  const trazadoRef    = useRef<Coordenada[]>([]);
  const sectoresRef   = useRef<SectorInfo[]>([]);
  const banderaRef    = useRef<string>("verde");
  /** Sin la columna del dueño en la base, el automático no corre. Ver `load`. */
  const faltaMigracionRef = useRef(false);
  // Desde cuándo viene lento o rápido cada auto. La amarilla automática decidía
  // SOLO por velocidad, sin exigir que el auto llevara detenido ningún tiempo:
  // de las 12 amarillas de Interlomas, 8 duraron 10 s o menos y tres duraron 3,
  // 4 y 6 segundos. Un auto "detenido" tres segundos no es un auto detenido, es
  // una curva lenta o ruido del GPS. Y cada una de esas se abre en abanico a
  // todos los teléfonos. Ver docs/PLAN_ADVERTENCIAS.md, punto 3.
  const lentoDesdeRef  = useRef<Map<string, number>>(new Map());
  const rapidoDesdeRef = useRef<Map<string, number>>(new Map());

  useEffect(() => { trazadoRef.current  = trazado;  }, [trazado]);
  useEffect(() => { sectoresRef.current = sectores; }, [sectores]);
  useEffect(() => { banderaRef.current  = bandera;  }, [bandera]);
  useEffect(() => { faltaMigracionRef.current = faltaMigracion; }, [faltaMigracion]);
  // El ciclo lee el switch de un ref: el valor puede cambiar en mitad de una
  // tanda y no debe reiniciar nada
  const amarillaAutoRef = useRef(amarillaAuto);
  useEffect(() => { amarillaAutoRef.current = amarillaAuto; }, [amarillaAuto]);

  // ── Al apagar el switch, bajar lo que el automático dejó puesto ──
  // Sin esto, una amarilla automática que estaba arriba cuando se apaga la
  // función se queda para siempre: el ciclo ya no corre y es el ciclo el único
  // que la devolvía a verde. Apagar una función tiene que dejar la pista
  // limpia, no con una bandera huérfana.
  useEffect(() => {
    if (amarillaAuto) return;
    (async () => {
      const { data } = await supabase
        .from("sectores_pista")
        .update({ bandera: "verde", auto_amarilla_piloto_id: null, auto_amarilla_silenciado_piloto_id: null })
        .not("auto_amarilla_piloto_id", "is", null)
        .select("nombre");
      for (const sec of data ?? []) {
        registrarLog({
          fecha_id: fechaId ?? null,
          tipo: "auto_yellow",
          descripcion: `🤖 ${(sec as { nombre: string }).nombre} vuelve a verde — se apagó la amarilla automática`,
        });
      }
    })();
  }, [amarillaAuto, fechaId]);

  // ── Cargar tipo de sesión ──────────────────────────────────────────────────
  useEffect(() => {
    if (!fechaId) return;
    supabase
      .from("fechas_evento")
      .select("tipo")
      .eq("id", fechaId)
      .single()
      .then(({ data }) => {
        if (data?.tipo) setSessionType(data.tipo as SessionType);
      });
  }, [fechaId]);

  // ── Auto-yellow helpers ────────────────────────────────────────────────────
  function findClosestIdx(lat: number, lng: number, tr: Coordenada[]): number {
    let minD = Infinity, closest = 0;
    tr.forEach((c, i) => {
      const d = (lat - c.lat) ** 2 + (lng - c.lng) ** 2;
      if (d < minD) { minD = d; closest = i; }
    });
    return closest;
  }

  function detectSectorByPos(lat: number, lng: number): SectorInfo | null {
    const t = trazadoRef.current;
    const s = sectoresRef.current;
    if (!t.length || !s.length) return null;
    const idx = findClosestIdx(lat, lng, t);
    return s.find(sec => sectorContienePunto(idx, sec.punto_inicio, sec.punto_fin)) || null;
  }

  // Quién puso cada amarilla automática vive en `sectores_pista`, no en la
  // memoria de este panel. Antes era un `autoYellowRef` del navegador, con dos
  // consecuencias: si ese panel se cerraba o se recargaba nadie recordaba
  // devolver el sector a verde y quedaba amarillo para siempre —incluso con un
  // solo panel abierto—, y con dos paneles cada uno tenía su propia idea de qué
  // amarillas eran suyas. En la tabla las comparten todos.
  //
  // Este auto se volvió a mover (o salió de la pista): suelta lo que retenía.
  // Son dos cosas distintas y las dos son suyas.
  //
  //  · La LLAVE. Si tiene una amarilla automática, vuelve a verde — pero solo
  //    si el sector sigue mostrando ESA amarilla. Si el director puso roja o
  //    doble amarilla encima, el dueño conserva la llave (no la suelta con
  //    ninguna bandera que no sea la verde) y al moverse NO le borra la orden
  //    al director: suelta la llave y deja la bandera donde está. Un auto
  //    arrancando no puede hacer desaparecer una roja.
  //  · El SILENCIO. Si estaba silenciado acá —el director le forzó la verde
  //    mientras seguía detenido— moverse es lo único que lo re-arma. Si
  //    después vuelve a parar, levanta amarilla para todos otra vez.
  async function soltarLoQueRetiene(pilotoId: string) {
    for (const sec of sectoresRef.current) {
      if (sec.auto_amarilla_piloto_id === pilotoId) {
        // Las condiciones van en el UPDATE y no solo en el `if`: si dos paneles
        // reciben el mismo dato del GPS a la vez, solo uno afecta la fila y solo
        // uno registra el regreso a verde.
        const { data } = await supabase
          .from("sectores_pista")
          .update({ bandera: "verde", auto_amarilla_piloto_id: null })
          .eq("id", sec.id)
          .eq("auto_amarilla_piloto_id", pilotoId)
          .eq("bandera", "amarilla")
          .select("id");
        if (data?.length) {
          registrarLog({
            fecha_id: fechaId ?? null,
            piloto_id: pilotoId,
            tipo: "auto_yellow",
            descripcion: `🤖 ${sec.nombre} vuelve a verde — pista despejada (automático)`,
          });
        } else {
          // El sector ya no muestra la amarilla automática: manda otra bandera
          // del director. Se suelta la llave sin tocarle la orden.
          await supabase
            .from("sectores_pista")
            .update({ auto_amarilla_piloto_id: null })
            .eq("id", sec.id)
            .eq("auto_amarilla_piloto_id", pilotoId)
            .neq("bandera", "amarilla");
        }
      }
      if (sec.auto_amarilla_silenciado_piloto_id === pilotoId) {
        await supabase
          .from("sectores_pista")
          .update({ auto_amarilla_silenciado_piloto_id: null })
          .eq("id", sec.id)
          .eq("auto_amarilla_silenciado_piloto_id", pilotoId);
      }
    }
  }

  async function checkAutoYellow(
    pilotoId: string,
    lat: number,
    lng: number,
    velocidad: number,
    dentroGeocerca: boolean | null,
  ) {
    if (!amarillaAutoRef.current) return;   // apagada para este evento
    if (faltaMigracionRef.current) return;
    if (banderaRef.current !== "verde") return;

    // Solo revertir si está CONFIRMADO fuera (false). Si es null/desconocido,
    // no hacer nada — el jitter del GPS en el borde de la geocerca causaba
    // un bucle encender/apagar cada 3 segundos.
    if (dentroGeocerca === false) {
      lentoDesdeRef.current.delete(pilotoId);
      rapidoDesdeRef.current.delete(pilotoId);
      await soltarLoQueRetiene(pilotoId);
      return;
    }
    if (dentroGeocerca !== true) return;

    const ahora = Date.now();

    if (velocidad <= DETENIDO_KMH) {
      // Dejó de ir rápido: se cae la cuenta para volver a verde
      rapidoDesdeRef.current.delete(pilotoId);
      // Y empieza (o sigue) la cuenta de detenido. La amarilla sale recién
      // cuando el auto lleva DETENIDO_MS seguidos bajo el umbral, que es el
      // mismo tiempo que ya se exige para dibujar el punto de auto detenido en
      // la pantalla de los demás. Eran dos reglas distintas para el mismo
      // hecho, y la que disparaba la bandera era la más nerviosa.
      const desde = lentoDesdeRef.current.get(pilotoId) ?? ahora;
      lentoDesdeRef.current.set(pilotoId, desde);
      if (ahora - desde < DETENIDO_MS) return;

      // Detenido en pista → amarilla en su sector, salvo que esta misma parada
      // ya esté silenciada: el director le forzó la verde acá y mientras no se
      // mueva no vuelve a levantar nada. Sin esto, la orden del director
      // duraría lo que tarda la lectura siguiente del GPS.
      const sector = detectSectorByPos(lat, lng);
      if (
        sector &&
        sector.bandera === "verde" &&
        !sector.auto_amarilla_piloto_id &&
        sector.auto_amarilla_silenciado_piloto_id !== pilotoId
      ) {
        // Reclamar el sector y ponerle la amarilla en la misma escritura, con
        // las tres condiciones puestas: el sector tiene que seguir en verde,
        // sin dueño y sin silenciarnos. Si no afectó filas, otro panel llegó
        // primero o el director cambió la bandera a mano en el intertanto — en
        // los dos casos esta amarilla no es nuestra y no se registra.
        const { data } = await supabase
          .from("sectores_pista")
          .update({ bandera: "amarilla", auto_amarilla_piloto_id: pilotoId })
          .eq("id", sector.id)
          .eq("bandera", "verde")
          .is("auto_amarilla_piloto_id", null)
          .or(`auto_amarilla_silenciado_piloto_id.is.null,auto_amarilla_silenciado_piloto_id.neq.${pilotoId}`)
          .select("id");
        if (!data?.length) return;
        registrarLog({
          fecha_id: fechaId ?? null,
          piloto_id: pilotoId,
          tipo: "auto_yellow",
          descripcion: `🤖 Amarilla automática en ${sector.nombre} — auto detenido en pista`,
        });
      }
    } else if (velocidad > REANUDA_KMH) {
      // Histéresis de velocidad: recién sobre REANUDA_KMH se considera "en
      // movimiento". En la banda intermedia no se toca nada (anti-parpadeo).
      lentoDesdeRef.current.delete(pilotoId);
      // Y además histéresis de TIEMPO: hay que sostener el movimiento. Quitar
      // la amarilla apenas el auto roza el umbral es lo que hacía que la misma
      // bandera se pusiera y se quitara dos veces en diez segundos.
      // Tarde para quitarla es seguro; temprano, no.
      const desde = rapidoDesdeRef.current.get(pilotoId) ?? ahora;
      rapidoDesdeRef.current.set(pilotoId, desde);
      if (ahora - desde < DETENIDO_MS) return;
      await soltarLoQueRetiene(pilotoId);
    } else {
      // Banda intermedia: ni detenido ni en movimiento. No se avanza ninguna de
      // las dos cuentas, pero tampoco se reinician: un auto que oscila entre 11
      // y 12 km/h no está ni arrancando ni parando.
    }
  }

  // ── Cargar trazado ─────────────────────────────────────────────────────────
  // Si se provee circuitoId, leer directo de `circuitos` (fuente de verdad única).
  // Cuando circuitoId cambia React re-ejecuta este efecto → mapa actualiza sin Realtime.
  // Fallback: tabla global `trazado_pista` (para compatibilidad).
  useEffect(() => {
    if (circuitoId === null) {
      // Evento sin circuito asignado: vista limpia, sin caer al trazado
      // global (que sería el de la última fecha activada)
      setTrazado([]);
      return;
    }
    if (circuitoId) {
      supabase
        .from("circuitos")
        .select("trazado_coords")
        .eq("id", circuitoId)
        .single()
        .then(({ data }) => { if (data?.trazado_coords?.length >= 2) setTrazado(data?.trazado_coords ?? []); });
    } else {
      getTrazadoActivo().then(c => { if (c) setTrazado(c); });
    }
  }, [circuitoId]);

  // ── Cargar sectores y suscribir cambios ────────────────────────────────────
  useEffect(() => {
    if (circuitoId === null) {
      // Evento sin circuito asignado: sin sectores (los globales son de otra fecha)
      setSectores([]);
      return;
    }
    const load = async () => {
      const { data } = await supabase.from("sectores_pista").select("*").order("orden");
      // Sin la columna del dueño, la amarilla automática no se puede devolver a
      // verde desde otro panel; sin la del silencio, la verde que fuerce el
      // director no aguanta un segundo. Faltando cualquiera de las dos, el
      // automático se apaga y se avisa en pantalla: preferimos decirlo a tener
      // un camino de respaldo que nunca se probó en pista.
      if (data?.length) setFaltaMigracion(
        !("auto_amarilla_piloto_id" in data[0]) ||
        !("auto_amarilla_silenciado_piloto_id" in data[0])
      );
      // Solo actualizar si cambió de verdad — evita redibujar el mapa en cada evento
      if (data) setSectores(prev => JSON.stringify(prev) === JSON.stringify(data) ? prev : data);
    };
    load();
    const ch = supabase
      .channel("dir-sectores")
      .on("postgres_changes", { event: "*", schema: "public", table: "sectores_pista" }, load)
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [circuitoId]);

  // ── Estado de pista (bandera global) ──────────────────────────────────────
  useEffect(() => {
    supabase
      .from("estado_pista")
      .select("bandera")
      .eq("activo", true)
      .single()
      .then(({ data }) => { if (data) setBandera(data.bandera); });

    const ch = supabase
      .channel("dir-bandera")
      .on("postgres_changes", { event: "*", schema: "public", table: "estado_pista" },
        payload => {
          const n = payload.new as any;
          // Solo eventos de la fila activa (evita cruces con otras tablas/filas)
          if (n?.activo === true && typeof n.bandera === "string") setBandera(n.bandera);
        })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, []);

  // ── Sesiones activas + ubicaciones en tiempo real ─────────────────────────
  useEffect(() => {
    let colorIdx = 0;

    const loadSessions = async () => {
      let pilotoIds: string[] | null = null;
      if (fechaId) {
        const { data: inscritos } = await supabase
          .from("inscripciones")
          .select("piloto_id")
          .eq("fecha_id", fechaId)
          .in("estado", ["confirmado", "en_pista"]);
        pilotoIds = inscritos?.map((i: any) => i.piloto_id) ?? [];
      }

      let query = supabase
        .from("sesiones")
        .select("piloto_id, bandera_piloto, pilotos(nombre)")
        .eq("estado", "activa");

      if (pilotoIds !== null) {
        if (pilotoIds.length === 0) { setPilotos(new Map()); return; }
        query = query.in("piloto_id", pilotoIds);
      }

      const { data } = await query;
      if (!data) return;

      setPilotos(prev => {
        const next      = new Map(prev);
        const activeIds = new Set(data.map((s: any) => s.piloto_id));
        for (const s of data as any[]) {
          if (!next.has(s.piloto_id)) {
            next.set(s.piloto_id, {
              piloto_id:           s.piloto_id,
              nombre:              s.pilotos?.nombre || "Piloto",
              lat: null, lng: null, velocidad: 0,
              dentro_geocerca:     null,
              dentro_recinto:      null,
              ultima_actualizacion: null,
              offline:             true,
              color:               COLORES[colorIdx++ % COLORES.length],
              bandera_piloto:      s.bandera_piloto ?? null,
            });
          } else {
            // Actualizar bandera_piloto si cambió
            const p = next.get(s.piloto_id)!;
            next.set(s.piloto_id, { ...p, bandera_piloto: s.bandera_piloto ?? null });
          }
        }
        for (const id of next.keys()) {
          if (!activeIds.has(id)) next.delete(id);
        }
        return next;
      });
    };

    loadSessions();

    const sesCh = supabase
      .channel("dir-sesiones")
      .on("postgres_changes", { event: "*", schema: "public", table: "sesiones" }, loadSessions)
      .subscribe();

    const locCh = supabase
      .channel("dir-ubicaciones")
      .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "ubicaciones_piloto" },
        payload => {
          const u = payload.new as any;
          setPilotos(prev => {
            const next = new Map(prev);
            const p    = next.get(u.piloto_id);
            if (p) {
              next.set(u.piloto_id, {
                ...p,
                lat:                  u.lat,
                lng:                  u.lng,
                velocidad:            u.velocidad ?? 0,
                dentro_geocerca:      u.dentro_geocerca,
                dentro_recinto:       u.dentro_recinto ?? null,
                ultima_actualizacion: new Date(),
              });
            } else {
              loadSessions();
            }
            return next;
          });
          if (u.lat && u.lng) {
            checkAutoYellow(u.piloto_id, u.lat, u.lng, u.velocidad ?? 0, u.dentro_geocerca ?? null);
          }
        })
      .subscribe();

    return () => {
      supabase.removeChannel(sesCh);
      supabase.removeChannel(locCh);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fechaId]);

  // ── Detección de pilotos offline ──────────────────────────────────────────
  useEffect(() => {
    const OFFLINE_MS = 20_000; // 20 s sin actualización = offline
    const id = setInterval(() => {
      const now = Date.now();
      setPilotos(prev => {
        let changed = false;
        const next = new Map(prev);
        for (const [pid, p] of next) {
          const shouldBeOffline =
            p.ultima_actualizacion === null ||
            now - p.ultima_actualizacion.getTime() > OFFLINE_MS;
          if (shouldBeOffline !== p.offline) {
            next.set(pid, { ...p, offline: shouldBeOffline });
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 5_000);
    return () => clearInterval(id);
  }, []);

  // ── Datos derivados ────────────────────────────────────────────────────────
  // Se adjunta la diferencia con el auto de adelante, tal como se la reparte a
  // cada piloto: el cartel del mapa y su pantalla muestran el MISMO número
  const pilotosList  = Array.from(pilotos.values()).map(p => ({
    ...p,
    gapAdelante: gaps?.[p.piloto_id]?.ad ?? null,
    gapTend:     gaps?.[p.piloto_id]?.tend ?? 0,
  }));
  const chipBandera  = globalFlagChip(bandera);

  const SESSION_LABEL: Record<SessionType, string> = {
    racing: "Carrera",
    track_day: "Track Day",
    entrenamiento: "Entrenamiento",
  };

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="rounded-2xl bg-gray-950 border border-gray-800 overflow-hidden flex flex-col">

      {/* ── HEADER ─────────────────────────────────────────────────────────── */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-800">
        <div className="flex items-center gap-2.5">
          <div className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse flex-shrink-0" />
          <span className="text-xs font-bold text-gray-300 uppercase tracking-widest">
            Dirección de Carrera
          </span>
          {fechaId && (
            <span className="text-xs text-gray-600 font-medium">
              · {SESSION_LABEL[sessionType]}
            </span>
          )}
        </div>
        <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border ${chipBandera.cls}`}>
          <span className="w-1.5 h-1.5 rounded-full bg-current flex-shrink-0" />
          {chipBandera.label}
        </div>
      </div>

      {faltaMigracion && (
        <div className="px-4 py-2 bg-red-950 border-b border-red-800 text-xs text-red-300 font-medium">
          ⚠ Amarilla automática DESACTIVADA — falta correr{" "}
          <span className="font-mono">docs/task-panel-unico-migration.sql</span> en Supabase.
          Las banderas por sector se siguen poniendo a mano.
        </div>
      )}

      {/* ── MAPA ───────────────────────────────────────────────────────────── */}
      {pilotosList.length > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-3 pb-0">
          {pilotosList.map(p => (
            <div key={p.piloto_id} className="flex items-center gap-1.5">
              <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: p.color }} />
              <span className="text-xs text-white/40">{p.nombre.split(" ")[0]}</span>
            </div>
          ))}
        </div>
      )}

      {/* `isolation` crea un contexto de apilado propio: los panes de Leaflet
          usan z-index de 400 a 700 y sin esto se dibujan por encima de la barra
          de pestañas al hacer scroll. Mismo patrón que LeafletSectoresMap. */}
      <div style={{ height: mapHeight, position: "relative", minHeight: 200, isolation: "isolate", zIndex: 0 }}>
        {trazado.length > 0 ? (
          <LeafletAdminMap
            trazado={trazado}
            sectores={sectores}
            bandera={bandera}
            pilotos={pilotosList}
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-gray-700">
            <p className="text-2xl">🗺</p>
            {circuitoId === null ? (
              <>
                <p className="text-sm">Sin circuito asignado a este evento</p>
                <p className="text-xs text-gray-600">Actívale uno en Config → Biblioteca de circuitos</p>
              </>
            ) : (
              <p className="text-sm">Sin trazado configurado</p>
            )}
          </div>
        )}
      </div>

    </div>
  );
}
