"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import dynamic from "next/dynamic";
import { getTrazadoActivo, getGeocercaActiva, puntoEnGeocerca, geocercaDefinida, registrarUbicacion, registrarTrazaGps, sectorContienePunto, sectorSlice, distanciaRecorridaKm, FRESCURA_POS_MS, type Coordenada, type GeocercaCoords, type FilaTrazaGps } from "@/lib/gps";
import { medirOffsetReloj, getOffsetReloj, aHoraServidor } from "@/lib/reloj";
import { vueltasDeCarrera, vueltasComparables, desdeLargadaMs, deadlineTanda } from "@/lib/carrera";
import { registrarLog } from "@/lib/log";
import { prepararTrazado, proyectar, progresoDesdeMeta, distanciaDeMeta, type TrazadoPreparado } from "@/lib/trazado";
import { abrirEmisorPosiciones, suscribirEstado, type GapsPiloto } from "@/lib/posiciones";
import { tendenciaGap } from "@/lib/gaps";
import { useContactoPista } from "@/lib/contacto";
import { registrarEventoCliente, fijarContextoDiagnostico, vaciarDiagnostico } from "@/lib/diagnostico";
import { supabase } from "@/lib/supabase";

const LeafletPilotMap = dynamic(() => import("@/components/LeafletPilotMap"), { ssr: false });
import {
  registrarPiloto,
  loginPiloto,
  cerrarSesion,
  getPiloto,
  agregarVehiculo,
  aprobarPrueba,
  generarQRToken,
} from "@/lib/auth";
import QRCode from "react-qr-code";

type Stage = "login" | "registro" | "prueba" | "eventos" | "app";
type SecView = "main" | "perfil" | "saldo" | "reglamento";

interface EventoActivo {
  inscripcionId: string;
  fechaId: string;
  campeonatoNombre: string;
  fechaNombre: string;
  tipo: "racing" | "track_day" | "entrenamiento";
  estadoInsc: string;
}
interface CampeonatoItem { id: string; nombre: string; temporada: number; descripcion: string | null; }
interface FechaItem {
  id: string; nombre: string; fecha_evento: string;
  autodromo: string | null; trazado: string | null;
  cupos_max: number; estado: string;
  tipo: "racing" | "track_day" | "entrenamiento";
  campeonato_id: string;
  // Marcha blanca: entra al evento apenas se inscribe, sin aprobación ni pago
  inscripcion_libre?: boolean;
}
interface InscripcionItem {
  id: string; fecha_id: string; estado: string; pago_estado: string;
}
type EstadoPiloto = "deshabilitado" | "pendiente" | "habilitado";

interface Sector {
  id: string;
  nombre: string;
  orden: number;
  punto_inicio: number;
  punto_fin: number;
  bandera: string;
}

// ── Cuestionario ──────────────────────────────────────────────
// Preguntas basadas en el Reglamento Deportivo y Técnico TCC 2026
const PREGUNTAS = [
  {
    pregunta: "Según el Reglamento Deportivo TCC, ¿cuántos cambios de línea puede realizar un piloto para defender su posición?",
    opciones: ["Dos cambios de línea antes del frenado", "Un solo cambio de línea antes de la zona de frenado", "Los que necesite, siempre que evite contacto", "Ninguno, la defensa activa no está permitida"],
    correcta: 1,
  },
  {
    pregunta: "Al mostrarse la bandera roja en pista, ¿qué debe hacer todo piloto según el reglamento TCC?",
    opciones: ["Acelerar para salir rápido de la zona peligrosa", "Reducir velocidad, no adelantar y dirigirse a boxes", "Solo se detienen los vehículos cercanos al incidente", "Puede continuar si se encuentra en la recta principal"],
    correcta: 1,
  },
  {
    pregunta: "Bajo bandera amarilla en un sector de pista, ¿se permite adelantar a otro vehículo?",
    opciones: ["Sí, si se hace con precaución y reduciendo velocidad", "Sí, solo si el auto adelantado circula muy lento", "No está permitido adelantar a ningún auto mientras se esté en sector de bandera amarilla", "Solo si el safety car ya regresó a boxes"],
    correcta: 2,
  },
  {
    pregunta: "Durante el procedimiento de Safety Car, ¿qué conducta está estrictamente prohibida?",
    opciones: ["Mantener distancia prudente con el auto de adelante", "Adelantar a otro competidor", "Reducir la velocidad al mínimo seguro", "Obedecer las instrucciones de Dirección de Carrera"],
    correcta: 1,
  },
  {
    pregunta: "¿Cuál de los siguientes elementos de seguridad personal es OBLIGATORIO para todo piloto según el Reglamento Técnico TCC 2026?",
    opciones: ["Intercomunicador de radio con el equipo", "HANS o sistema equivalente de protección cervical", "Guantes de cuero sin certificación específica", "Casco de motociclismo con visera integrada"],
    correcta: 1,
  },
  {
    pregunta: "Según el Reglamento TCC, ¿qué obligación tiene el piloto respecto a la cámara de video a bordo?",
    opciones: ["Es recomendada pero no obligatoria", "Solo es obligatoria en carreras, no en entrenamientos", "Debe estar correctamente instalada, encendida y operativa durante clasificación y carreras", "Solo la exige el autódromo, no el reglamento TCC"],
    correcta: 2,
  },
  {
    pregunta: "Según el Reglamento Deportivo TCC, ¿cuál de las siguientes conductas es considerada FALTA GRAVE?",
    opciones: ["Retraso menor al formarse en la grilla de salida", "Sobrepaso bajo Safety Car o bajo bandera amarilla", "Exceder levemente los límites de pista sin obtener ventaja", "Primera infracción operativa menor sin consecuencias"],
    correcta: 1,
  },
  {
    pregunta: "Cuando un piloto se salta una chicana y obtiene ventaja deportiva, ¿qué establece el reglamento TCC como primera consecuencia?",
    opciones: ["Nada, si no hay reclamo formal no se actúa", "Devolver la posición o exponerse a penalidad de 10 segundos", "Solo se sanciona a partir de la segunda infracción", "El piloto debe reportarlo voluntariamente al terminar la carrera"],
    correcta: 1,
  },
  {
    pregunta: "¿Qué puede ocurrir si un piloto no asiste a la reunión obligatoria de pilotos antes de una fecha TCC?",
    opciones: ["Nada, la asistencia es solo recomendada", "Puede ser sancionado, largar desde el último lugar o quedar impedido de participar", "Solo pierde el punto extra de qualy", "Debe pagar una multa económica establecida en el reglamento"],
    correcta: 1,
  },
  {
    pregunta: "Si una carrera TCC es detenida definitivamente habiendo completado el 50% o más de su duración programada, ¿qué establece el reglamento?",
    opciones: ["No se asigna puntaje en ningún caso", "La organización puede asignar puntaje completo según el último orden oficial determinado", "La carrera se reprograma obligatoriamente en otra fecha", "Solo se asigna puntaje a los tres primeros clasificados"],
    correcta: 1,
  },
];

// Para la sección Reglamento
const BANDERAS_INFO = [
  { color: "bg-red-500",    nombre: "Bandera roja",            desc: "Detención inmediata de todos los vehículos en pista. El cobro se pausa. Ningún piloto puede ignorarla." },
  { color: "bg-yellow-400", nombre: "Bandera amarilla",        desc: "Peligro en la zona indicada. Reducir velocidad, no adelantar y estar preparado para detenerse." },
  { color: "bg-yellow-400", nombre: "Bandera amarilla doble",  desc: "Peligro grave o vehículo detenido en pista. Velocidad máxima reducida. Adelantar estrictamente prohibido." },
  { color: "bg-green-500",  nombre: "Bandera verde",           desc: "Pista despejada. Circulación normal habilitada." },
  { color: "bg-orange-500", nombre: "Safety Car",              desc: "Vehículo de seguridad en pista. Todos los pilotos deben seguirlo sin adelantar." },
  { color: "bg-white border border-gray-600", nombre: "Bandera blanca", desc: "Vehículo lento en pista (ambulancia, grúa, seguridad). Precaución máxima." },
  { color: "bg-gray-900 border border-gray-600",  nombre: "Bandera negra", desc: "El piloto señalado debe ingresar a boxes inmediatamente." },
];

// ── Secciones del reglamento TCC 2026 (para mostrar en la app) ──
const REGLAMENTO_TCC = [
  {
    titulo: "Espíritu de la categoría",
    icono: "🏎️",
    items: [
      "TCC es una categoría competitiva, amateur y formativa basada en el respeto, caballerosidad y seguridad.",
      "La competencia en pista NO autoriza maniobras temerarias, agresivas o antideportivas.",
      "Todo piloto debe mantener autocontrol, respeto por los demás y por las autoridades de carrera.",
    ],
  },
  {
    titulo: "Conducta en pista",
    icono: "⚠️",
    items: [
      "Defensa de posición: solo UN cambio de línea antes de la zona de frenado. No se permite zigzaguear.",
      "Derecho al espacio: si el auto atacante tiene superposición suficiente antes del frenado, ambos deben dejar espacio.",
      "Sobrepaso: respetar siempre el espacio del adversario. El atacante sin superposición debe levantar.",
      "Reincorporación: al volver a pista luego de una salida, hacerlo de forma segura sin interferir con los que vienen.",
      "Conductas prohibidas: contacto evitable, frenadas injustificadas, más de un cambio de línea para defender, sobrepasos bajo bandera amarilla o safety car.",
    ],
  },
  {
    titulo: "Protocolo de banderas",
    icono: "🚩",
    items: [
      "🔴 Bandera Roja: detención INMEDIATA. Reducir velocidad, no adelantar, dirigirse a boxes según instrucción.",
      "🟡 Bandera Amarilla: peligro en la zona. Reducir velocidad, NO adelantar (salvo auto detenido con falla).",
      "🟡🟡 Doble Amarilla: peligro grave. Velocidad máxima reducida. Adelantar estrictamente prohibido.",
      "🟢 Bandera Verde: pista libre, circulación normal habilitada.",
      "🚗 Safety Car: seguir al vehículo de seguridad, mantener orden, NO adelantar.",
      "⬜ Bandera Blanca: vehículo lento en pista (ambulancia, grúa). Máxima precaución.",
      "⬛ Bandera Negra: el piloto señalado debe ingresar a boxes inmediatamente.",
    ],
  },
  {
    titulo: "Seguridad del piloto — Obligatorio",
    icono: "🛡️",
    items: [
      "Casco apto para automovilismo deportivo, en buen estado, correctamente ajustado.",
      "HANS o sistema equivalente de protección cervical homologado. Su uso es OBLIGATORIO.",
      "Buzo ignífugo apto para automovilismo deportivo, sin roturas ni modificaciones.",
      "Balaclava ignífuga bajo el casco durante toda la actividad en pista.",
      "Guantes ignífugos aptos para automovilismo deportivo.",
      "Zapatos o botas ignífugas. No se permiten zapatillas ni calzado de calle.",
      "Todo el equipamiento debe usarse correctamente durante: entrenamientos, clasificación y carreras.",
    ],
  },
  {
    titulo: "Safety Car y neutralizaciones",
    icono: "🚨",
    items: [
      "Bajo Safety Car: mantener posición, velocidad controlada y fila ordenada. NO adelantar.",
      "El puntero es responsable de mantener velocidad pareja y constante durante el procedimiento.",
      "Relanzamiento: no adelantar hasta la señal oficial de reinicio dada por Dirección de Carrera.",
      "Si la carrera se suspende antes del 50%: posible medio puntaje o sin puntaje.",
      "Si la carrera se suspende con 50% o más completado: se puede asignar puntaje completo según el último orden oficial.",
    ],
  },
  {
    titulo: "Sanciones — Tabla base TCC",
    icono: "⚖️",
    items: [
      "Falta Leve: advertencia o penalidad de 0 a 10 seg. (ej: exceso menor de límites sin ventaja, retraso en grilla).",
      "Falta Media: 5 a 20 seg. o pérdida de grilla (ej: saltarse chicana, defensa irregular, exceso de velocidad en pits).",
      "Falta Grave: 20 seg., exclusión o suspensión (ej: sobrepaso bajo amarilla/safety car, desobedecer bandera roja, maniobra temeraria).",
      "Chicana: 1ª infracción → devolver posición o 10 seg. | 2ª → 20 seg. | 3ª → exclusión de carrera.",
      "Falsa largada: penalidad de tiempo, pérdida de posición o exclusión según gravedad.",
      "La organización puede agravar o reducir cualquier sanción según los antecedentes del caso.",
    ],
  },
  {
    titulo: "Reunión de pilotos",
    icono: "📋",
    items: [
      "La reunión de pilotos es OBLIGATORIA para todos los participantes de cada fecha.",
      "El piloto que no asista puede ser sancionado, largar desde el último lugar o quedar impedido de participar.",
      "En la reunión se informan: horarios, límites de pista, chicanas, banderas, largada, safety car, sanciones especiales.",
    ],
  },
];

// Config visual para la pizarra de banderas
const FLAG_CONFIG: Record<string, {
  bg: string; border: string; color: string; subColor: string;
  emoji: string; title: string; desc: string; pulse: boolean;
}> = {
  // Colores SÓLIDOS y llamativos (fondo = color real de la bandera, sin pulso)
  verde:          { bg: "bg-green-600",  border: "border-green-700",  color: "text-white",      subColor: "text-white/80",   emoji: "🟢",    title: "PISTA LIBRE",      desc: "Circulación normal habilitada",                       pulse: false },
  // Antes de la largada la pista NO está libre: gris neutro, sin color de
  // bandera. Pasa a verde recién cuando el director marca la largada.
  formacion:      { bg: "bg-gray-500",   border: "border-gray-600",   color: "text-white",      subColor: "text-white/80",   emoji: "🏳️",    title: "VUELTA DE FORMACIÓN", desc: "Pista no habilitada · Seguir al pace car · No adelantar", pulse: false },
  amarilla:       { bg: "bg-yellow-400", border: "border-yellow-500", color: "text-black",      subColor: "text-black/70",   emoji: "🟡",    title: "BANDERA AMARILLA", desc: "Reducir velocidad · Prohibido adelantar",              pulse: false },
  amarilla_doble: { bg: "bg-yellow-400", border: "border-yellow-500", color: "text-black",      subColor: "text-black/70",   emoji: "🟡🟡", title: "DOBLE AMARILLA",   desc: "Peligro grave · Velocidad reducida · No adelantar",    pulse: false },
  roja:           { bg: "bg-red-600",    border: "border-red-700",    color: "text-white",      subColor: "text-white/85",   emoji: "🔴",    title: "BANDERA ROJA",     desc: "Detención inmediata · Dirigirse a boxes",              pulse: false },
  safety_car:     { bg: "bg-yellow-400", border: "border-yellow-500", color: "text-black",      subColor: "text-black/70",   emoji: "🚗",    title: "SAFETY CAR",       desc: "Seguir al safety car · No adelantar",                 pulse: false },
  blanca:         { bg: "bg-gray-100",   border: "border-gray-300",   color: "text-gray-900",   subColor: "text-gray-600",   emoji: "⬜",    title: "VEHÍCULO LENTO",  desc: "Máxima precaución · No adelantar",                    pulse: false },
  negra:          { bg: "bg-black",      border: "border-gray-700",   color: "text-white",      subColor: "text-white/70",   emoji: "⬛",    title: "INGRESE A BOXES", desc: "El piloto señalado debe retirarse de pista",          pulse: false },
  // ── Task #58: banderas personales, de sector y cuadros ──
  negra_blanco:   { bg: "bg-gray-800",   border: "border-gray-600",   color: "text-white",      subColor: "text-white/70",   emoji: "⬛⬜", title: "ADVERTENCIA",      desc: "Conducta antideportiva · Última advertencia",         pulse: false },
  azul:           { bg: "bg-blue-600",   border: "border-blue-700",   color: "text-white",      subColor: "text-white/80",   emoji: "🔵",    title: "BANDERA AZUL",     desc: "Auto más rápido se aproxima · Facilite el paso",      pulse: false },
  taller:         { bg: "bg-violet-600", border: "border-violet-700", color: "text-white",      subColor: "text-white/80",   emoji: "🔧",    title: "INGRESE A TALLER", desc: "Dirigirse a boxes de inmediato",                      pulse: false },
  rayas:          { bg: "bg-yellow-400", border: "border-red-600",    color: "text-red-700",    subColor: "text-red-800/80", emoji: "⚠️",    title: "PISTA RESBALADIZA", desc: "Aceite o escombros en el sector · Máxima precaución", pulse: false },
  cuadros:        { bg: "bg-black",      border: "border-gray-600",   color: "text-white",      subColor: "text-white/70",   emoji: "🏁",    title: "BANDERA DE CUADROS", desc: "Fin de la sesión · Ingrese a boxes",                pulse: false },
  // No es una bandera: es la ausencia de información. Reemplaza al verde
  // —que es el único que tranquiliza— y nunca a una advertencia.
  sin_contacto:   { bg: "bg-gray-900",   border: "border-amber-500",  color: "text-amber-400",  subColor: "text-amber-200/80", emoji: "📵",  title: "SIN CONTACTO",     desc: "No se está recibiendo el estado de pista · Máxima precaución", pulse: true },
};

// ── Task #58: detección de sector por posición GPS ────────────
function findClosestIdx(lat: number, lng: number, trazado: Coordenada[]): number {
  let minD = Infinity, closest = 0;
  trazado.forEach((c, i) => {
    const d = (lat - c.lat) ** 2 + (lng - c.lng) ** 2;
    if (d < minD) { minD = d; closest = i; }
  });
  return closest;
}

// ── Componente: Speed Card (zona amarilla portrait) ──────────
// ── PIZARRA LANDSCAPE — Rediseño visual del modo conducción ─────────────
// Capa 100% presentacional: recibe la bandera efectiva YA resuelta por la
// jerarquía existente (cuadros > roja > personal > sector > global), el
// trazado y los sectores. No contiene lógica de negocio ni suscripciones.
// El color de fondo domina la pantalla; el circuito flota como SVG.
function PizarraLandscape({
  trazado,
  sectores,
  bandera,
  esPersonal,
  sinContacto,
  sectorIncierto,
  ultimaVuelta,
  gaps,
  posicion,
  detenidos,
  dormida,
  onDespertar,
  onSalir,
}: {
  trazado: Coordenada[];
  sectores: Sector[];
  bandera: string;
  esPersonal: boolean;
  /**
   * No se puede asegurar que esta pantalla esté al día. Cuando la bandera
   * tranquiliza, `bandera` ya llega como "sin_contacto"; esto es para avisarlo
   * también cuando se está mostrando una advertencia, que no se reemplaza.
   */
  sinContacto?: boolean;
  /**
   * La bandera que se muestra NO es la del sector del piloto: es la más grave
   * que hay en pista, porque su posición venció y no se puede ubicar. Más vale
   * una amarilla de más que una de menos.
   */
  sectorIncierto?: boolean;
  /**
   * Alguien ya cruzó la meta final y este piloto todavía no: su próxima pasada
   * por meta termina su carrera. Es un aviso chico a propósito — la bandera a
   * cuadros entera es de quien ya cruzó, y el que sigue girando sigue
   * corriendo.
   */
  ultimaVuelta?: boolean;
  /** Datos de carrera: posición, vuelta y diferencias con los rivales */
  gaps?: (GapsPiloto & { tendAd: number; tendAt: number }) | null;
  /**
   * Posición GPS del PROPIO piloto, para el punto rojo sobre el trazado.
   * Solo la suya: en modo conducción no se muestran los demás autos.
   */
  posicion?: { lat: number; lng: number } | null;
  /**
   * Autos DETENIDOS en pista. Es la única excepción a no mostrar a los demás,
   * y solo con bandera roja: la roja se impone sobre la advertencia de sector,
   * así que el auto detenido queda invisible justo cuando hay que saber por
   * dónde pasar con cuidado.
   */
  detenidos?: { lat: number; lng: number }[];
  /** Pantalla en reposo: el auto lleva rato detenido */
  dormida?: boolean;
  /** Sacar el reposo (toque del piloto) */
  onDespertar?: () => void;
  /** Salir del modo conducción (se dispara con pulsación larga) */
  onSalir?: () => void;
}) {
  // Fondo por bandera (el color ES la información)
  const FONDOS: Record<string, string> = {
    verde:          "#15803d",
    formacion:      "#52525b",
    amarilla:       "#f5b400",
    amarilla_doble: "#f5b400",
    roja:           "#b91c1c",
    safety_car:     "#c2570b",
    azul:           "#1d4ed8",
    negra:          "#000000",
    negra_blanco:   "linear-gradient(135deg, #ffffff 50%, #000000 50%)",
    taller:         "#000000",
    cuadros:        "repeating-conic-gradient(#18181b 0% 25%, #fafafa 0% 50%) 50% / 130px 130px",
    rayas:          "repeating-linear-gradient(90deg, #f5b400 0 90px, #dc2626 90px 180px)",
    blanca:         "#e5e7eb",
    sin_contacto:   "#111827",
  };
  const TEXTOS: Record<string, string> = {
    verde:          "Circulación normal habilitada",
    formacion:      "Vuelta de formación · No adelantar",
    amarilla:       "Circulación sector amarillo",
    amarilla_doble: "Circulación sector amarillo",
    roja:           "Detención total de la pista",
    safety_car:     "Seguir al Safety Car — no adelantar",
    azul:           "Dejar pasar a un piloto más rápido",
    negra:          "Bandera negra",
    negra_blanco:   "Bandera de advertencia",
    taller:         "Bandera de taller",
    cuadros:        "Fin de la sesión / carrera",
    rayas:          "Superficie deslizante",
    blanca:         "Último giro",
  };
  const ICONOS: Record<string, string> = {
    negra: "⚑", negra_blanco: "⚑", cuadros: "🏁", rayas: "❚❚", taller: "●",
    formacion: "⚑",
  };

  const fondo  = FONDOS[bandera] || FONDOS.verde;
  const texto  = TEXTOS[bandera] || "";
  const icono  = ICONOS[bandera] || "✓";
  const oscuro = bandera === "blanca"; // único fondo claro sin zonas oscuras

  // Circuito: blanco sobre negro/cuadros, rojo sobre rojo (con borde blanco),
  // amarillo completo con Safety Car, verde en el resto
  const colorCircuito =
    bandera === "negra" || bandera === "cuadros" ? "#ffffff"
    : bandera === "roja" ? "#ef4444"
    : bandera === "safety_car" ? "#facc15"
    : "#22c55e";

  // Los tramos de sector mantienen su información visual (incluso con
  // circuito blanco en negra/cuadros); solo la roja domina todo
  const mostrarSectores = bandera !== "roja";
  const COLOR_SECTOR: Record<string, string> = { amarilla: "#facc15", rayas: "#f97316", roja: "#ef4444" };

  // ── Estas dos van ACÁ ARRIBA, y no es cosmético ──────────────
  //
  // Estaban declaradas 110 líneas más abajo, después del bloque que arma el
  // SVG. `fondoClaro` se lee dentro de `detenidos.map(...)`, y ese map se
  // evalúa aquí mismo, al construir el JSX — no después. Con `detenidos`
  // vacío el callback nunca corre y nadie lee la variable, así que la app
  // funcionó así durante semanas. En cuanto aparece el PRIMER auto detenido
  // en pista, el callback corre, lee una `const` que todavía no se ha
  // inicializado y lanza:
  //
  //   ReferenceError: Cannot access 'fondoClaro' before initialization
  //
  // Como el error ocurre durante el render y no hay error boundary, React
  // desmonta la aplicación entera y no vuelve. El piloto se queda sin
  // pantalla y sin banderas hasta que recarga a mano.
  //
  // Pasó dos veces el 19-12-2026 en Codegua, a las 14:58:33 y a las 17:06:19,
  // en once teléfonos en el mismo segundo las dos veces. Parecía culpa de la
  // bandera amarilla automática porque un auto detenido dispara las dos cosas
  // a la vez: la amarilla de su sector y el primer punto en `detenidos`.
  const fondoMixto = bandera === "cuadros" || bandera === "negra_blanco" || bandera === "rayas";
  // Fondos claros o amarillentos: sobre ellos el halo amarillo del auto
  // detenido no se distingue, así que el halo se invierte a oscuro
  const fondoClaro = bandera === "amarilla" || bandera === "amarilla_doble"
    || bandera === "safety_car" || bandera === "blanca" || fondoMixto;

  // Proyección lat/lng → SVG (misma técnica del mapa de la vista vertical)
  const W = 1000, H = 520, PAD = 80;
  let svg: React.ReactNode = null;
  if (trazado.length >= 2) {
    const lats = trazado.map(c => c.lat);
    const lngs = trazado.map(c => c.lng);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
    const dLat = maxLat - minLat || 0.0001;
    const dLng = maxLng - minLng || 0.0001;
    const scale = Math.min((W - PAD * 2) / dLng, (H - PAD * 2) / dLat);
    const offX  = (W - dLng * scale) / 2;
    const offY  = (H - dLat * scale) / 2;
    const toX = (lng: number) => offX + (lng - minLng) * scale;
    const toY = (lat: number) => H - offY - (lat - minLat) * scale;
    const path = (pts: Coordenada[]) =>
      pts.map((c, i) => `${i === 0 ? "M" : "L"} ${toX(c.lng).toFixed(1)} ${toY(c.lat).toFixed(1)}`).join(" ");
    const fullPath = path(trazado);

    svg = (
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{
          width: "min(calc(var(--uw) * 90), 1500px)",
          maxHeight: "calc(var(--uh) * 68)",
          filter: "drop-shadow(0 10px 16px rgba(0,0,0,0.35))",
        }}
      >
        {/* Círculo naranjo de la bandera de taller, detrás del circuito */}
        {bandera === "taller" && <circle cx={W / 2} cy={H / 2} r={H * 0.44} fill="#f97316" />}
        {/* Borde blanco elevado + trazo principal */}
        <path d={fullPath} fill="none" stroke="#ffffff" strokeWidth={30} strokeLinecap="round" strokeLinejoin="round" opacity={0.95} />
        <path d={fullPath} fill="none" stroke={colorCircuito} strokeWidth={21} strokeLinecap="round" strokeLinejoin="round" />
        {mostrarSectores && sectores.map(s => {
          if (s.bandera === "verde") return null;
          const d = path(sectorSlice(trazado, s.punto_inicio, s.punto_fin));
          // Rayas: base amarilla + tramos rojos intercalados (franjas)
          if (s.bandera === "rayas") {
            return (
              <g key={s.id}>
                <path d={d} fill="none" stroke="#facc15" strokeWidth={21} strokeLinecap="round" strokeLinejoin="round" />
                <path d={d} fill="none" stroke="#ef4444" strokeWidth={21} strokeDasharray="14 14" strokeLinejoin="round" />
              </g>
            );
          }
          return (
            <path
              key={s.id}
              d={d}
              fill="none"
              stroke={COLOR_SECTOR[s.bandera] || "#facc15"}
              strokeWidth={21}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        })}
        {/* Punto del propio piloto, el mismo que muestra el mapa de la vista
            vertical. Va último para quedar encima del trazado y los sectores.
            El anillo blanco es lo que lo hace visible sobre cualquier bandera:
            con la roja, el punto rojo solo se perdería contra el fondo.
            Si el piloto está lejos del circuito el viewBox lo recorta solo, que
            es lo correcto — mejor sin punto que un punto pegado a un borde. */}
        {/* Autos detenidos. Se ven SIEMPRE, con cualquier bandera: que haya un
            auto parado en pista es una advertencia de seguridad y no depende de
            qué bandera esté puesta.
            Van ANTES del punto propio para que el suyo quede siempre arriba y
            nunca se confunda con uno ajeno.
            El punto es amarillo —el color que ya significa "precaución acá"—
            pero lleva anillo oscuro y borde blanco: sobre la bandera amarilla o
            la de rayas, un punto amarillo suelto se perdería. Los tres aros
            garantizan que se vea sobre cualquier fondo. */}
        {detenidos?.map((d, i) => (
          <g key={i}>
            <circle cx={toX(d.lng)} cy={toY(d.lat)} r={34}
              fill={fondoClaro ? "rgba(28,25,23,0.3)" : "rgba(250,204,21,0.35)"}>
              <animate attributeName="r" values="26;38;26" dur="1.6s" repeatCount="indefinite" />
            </circle>
            <circle cx={toX(d.lng)} cy={toY(d.lat)} r={22} fill="none" stroke="#ffffff" strokeWidth={4} />
            <circle cx={toX(d.lng)} cy={toY(d.lat)} r={17} fill="#facc15" stroke="#1c1917" strokeWidth={7} />
          </g>
        ))}
        {posicion && (
          <g>
            <circle cx={toX(posicion.lng)} cy={toY(posicion.lat)} r={30} fill="rgba(239,68,68,0.3)" />
            <circle
              cx={toX(posicion.lng)}
              cy={toY(posicion.lat)}
              r={16}
              fill="#ef4444"
              stroke="#ffffff"
              strokeWidth={7}
            />
          </g>
        )}
      </svg>
    );
  }

  // ── Datos de carrera sobre el fondo de bandera ──────────────
  // Un número con su flecha de tendencia. La flecha apunta según cómo cambia el
  // valor con signo, y el color dice si eso le conviene al piloto: perder
  // terreno contra el de adelante y que el de atrás se acerque son ambos rojos.
  const colorDato = oscuro ? "#111827" : "#ffffff";

  // ── Fondos de dos tonos ──────────────────────────────────────
  // La bandera a cuadros, la negra con blanco y la de rayas tienen zonas claras
  // y oscuras a la vez, así que NINGÚN color de letra funciona por sí solo: la
  // letra blanca desaparecía sobre los cuadros blancos. Se mantiene el texto
  // blanco y se le pone un halo oscuro detrás: sobre las zonas negras el halo
  // no se nota, y sobre las blancas es lo que hace legible la letra.
  // Un halo difuso no alcanza sobre un fondo tan movido: lo que hace legible la
  // letra es un contorno nítido. `paintOrder: stroke` lo dibuja DEBAJO del
  // relleno, así que engorda la letra por fuera en vez de comérsela por dentro.
  const haloDato = fondoMixto
    ? "0 0 6px rgba(0,0,0,0.95), 0 0 14px rgba(0,0,0,0.85), 0 3px 6px rgba(0,0,0,0.8)"
    : "none";
  const contorno = (grosor: string): React.CSSProperties =>
    fondoMixto
      ? { WebkitTextStroke: `${grosor} rgba(0,0,0,0.9)`, paintOrder: "stroke fill", textShadow: haloDato }
      : {};
  const Dato = ({ valor, tend, alinear }: { valor: number | null; tend: number; alinear: "left" | "right" }) => {
    if (valor == null) return <span />;
    // tend = +1 la distancia crece, -1 se achica.
    //
    // La FLECHA dice el hecho físico y es igual en los dos lados:
    //   ▼ me estoy acercando   ·   ▲ me estoy alejando
    //
    // El COLOR dice si eso me conviene, y ahí sí se invierte:
    //   adelante → acercarme es bueno (verde), alejarme es malo (rojo)
    //   atrás    → que se acerque es malo (rojo), que se aleje es bueno (verde)
    //
    // El signo del número no participa de nada de esto: + es la etiqueta del
    // piloto de adelante y − la del de atrás.
    const bueno = alinear === "left" ? tend < 0 : tend > 0;
    const flechaArriba = tend > 0;
    const color = tend === 0 ? (oscuro ? "#4b5563" : "rgba(255,255,255,0.55)")
      : bueno ? "#22c55e" : "#ef4444";
    const txt = (alinear === "left" ? "+" : "−") + Math.abs(valor).toFixed(1).replace(".", ",") + "s";
    return (
      <span className="flex items-center gap-2" style={{ color: colorDato, ...contorno("3px") }}>
        <span style={{ fontSize: "clamp(22px, calc(var(--uw) * 4.4), 52px)", fontWeight: 800, letterSpacing: "-0.02em" }}>{txt}</span>
        {tend !== 0 && (
          <span style={{ color, fontSize: "clamp(16px, calc(var(--uw) * 3), 34px)", lineHeight: 1 }}>
            {flechaArriba ? "▲" : "▼"}
          </span>
        )}
      </span>
    );
  };

  // ── Fijar y salir ───────────────────────────────────────────
  // Un toque fija el modo. Para salir hay que MANTENER presionado: con el auto
  // en pista los toques accidentales sobran, y salirse del pizarrón a 130 km/h
  // por un golpe en la baliza sería peor que no tener el modo.
  const [saliendo, setSaliendo] = useState(false);
  const salirRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iniciarSalida = () => {
    setSaliendo(true);
    salirRef.current = setTimeout(() => { setSaliendo(false); onSalir?.(); }, 1500);
  };
  const cancelarSalida = () => {
    setSaliendo(false);
    if (salirRef.current) { clearTimeout(salirRef.current); salirRef.current = null; }
  };

  // La pantalla se mide en PÍXELES, no en vw/vh. Con unidades de viewport el
  // contenedor rotado terminaba con el ancho y el alto intercambiados y el
  // pizarrón salía cortado; midiendo no queda lugar a ambigüedad.
  const [pantalla, setPantalla] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const medir = () => setPantalla({ w: window.innerWidth, h: window.innerHeight });
    medir();
    window.addEventListener("resize", medir);
    window.addEventListener("orientationchange", medir);
    return () => {
      window.removeEventListener("resize", medir);
      window.removeEventListener("orientationchange", medir);
    };
  }, []);

  // El pizarrón SIEMPRE se dibuja apaisado. Si la pantalla está vertical se
  // rota el contenido: el piloto gira el teléfono y lo ve derecho, sin que el
  // sistema tenga que rotar nada. Se decide MIDIENDO, no preguntándole al
  // sensor, así que no puede quedar desincronizado con lo que se ve.
  const rotar = pantalla.h > pantalla.w;
  const anchoPiz = rotar ? pantalla.h : pantalla.w;
  const altoPiz  = rotar ? pantalla.w : pantalla.h;

  return (
    <div
      className="flex flex-col"
      onPointerDown={iniciarSalida}
      onPointerUp={cancelarSalida}
      onPointerLeave={cancelarSalida}
      onPointerCancel={cancelarSalida}
      style={{
        position: "fixed", inset: 0, zIndex: 2000, background: fondo,
        maxWidth: "none", touchAction: "none", overflow: "hidden",
        // Sin esto, la pulsación larga para salir dispara el selector de
        // texto de iOS y aparece la lupa encima del pizarrón
        userSelect: "none", WebkitUserSelect: "none", WebkitTouchCallout: "none",
      } as React.CSSProperties}
    >
    {/* ── Reposo: la pantalla parece apagada ─────────────────────
        Negro sólido por encima de todo. En OLED un píxel negro está apagado,
        así que el ahorro es real y no cosmético. El teléfono NO se bloquea: la
        pantalla sigue encendida y el GPS sigue corriendo, que es lo que permite
        despertar sola al moverse.

        El toque se detiene acá y no llega al pizarrón: despertar no debe
        arrancar por accidente la pulsación larga que sale del modo conducción. */}
    {dormida && (
      <div
        onPointerDown={(e) => { e.stopPropagation(); onDespertar?.(); }}
        style={{
          position: "fixed", inset: 0, zIndex: 3000,
          background: "#000000", touchAction: "none",
        }}
      />
    )}
    <div
      className="flex flex-col"
      style={{
        position: "absolute", top: "50%", left: "50%",
        width: anchoPiz || undefined, height: altoPiz || undefined,
        // Rotar alrededor del CENTRO evita la aritmética de esquinas, que es
        // justo donde se había roto
        transform: `translate(-50%, -50%)${rotar ? " rotate(90deg)" : ""}`,
        background: fondo,
        // Las unidades de la pizarra van contra SU propio tamaño, en píxeles, y
        // no contra el viewport: si no, al rotar los textos salen diminutos
        ["--uw" as string]: `${anchoPiz / 100}px`,
        ["--uh" as string]: `${altoPiz / 100}px`,
      } as React.CSSProperties}
    >
      {/* Sin contacto mientras se muestra una ADVERTENCIA: la advertencia
          manda y el aviso va al lado. Cuando la bandera es de las que
          tranquilizan, `bandera` ya llega como "sin_contacto" y esto no se
          dibuja: no hay dos avisos para lo mismo. */}
      {((sinContacto && bandera !== "sin_contacto") || sectorIncierto) && (
        <div
          className="absolute inset-x-0 flex justify-center pointer-events-none"
          style={{ top: 0, zIndex: 4 }}
        >
          <span
            style={{
              background: "#111827", color: "#fbbf24", fontWeight: 800,
              fontSize: "clamp(10px, calc(var(--uw) * 1.7), 18px)",
              letterSpacing: "0.12em",
              padding: "calc(var(--uh) * 0.7) calc(var(--uw) * 2)",
              borderBottomLeftRadius: "10px", borderBottomRightRadius: "10px",
            }}
          >
            {sinContacto && bandera !== "sin_contacto"
              ? "📵 SIN CONTACTO · ESTE AVISO PUEDE ESTAR VIEJO"
              : "📍 BANDERA EN PISTA · NO SE PUEDE UBICAR TU SECTOR"}
          </span>
        </div>
      )}

      {/* Alguien ya terminó: la próxima pasada por meta es la última. Chico y
          en una esquina: no es la bandera de este piloto, es un aviso. */}
      {ultimaVuelta && (
        <div
          className="absolute pointer-events-none"
          style={{ top: "calc(var(--uh) * 1.2)", right: "calc(var(--uw) * 1.5)", zIndex: 4 }}
        >
          <span
            style={{
              display: "inline-flex", alignItems: "center", gap: "calc(var(--uw) * 0.8)",
              background: "#fafafa", color: "#18181b", fontWeight: 900,
              fontSize: "clamp(9px, calc(var(--uw) * 1.5), 16px)",
              letterSpacing: "0.1em", borderRadius: "999px",
              padding: "calc(var(--uh) * 0.6) calc(var(--uw) * 1.6)",
              border: "2px solid #18181b",
            }}
          >
            <span
              style={{
                width: "calc(var(--uw) * 2.4)", height: "calc(var(--uw) * 2.4)",
                background: "repeating-conic-gradient(#18181b 0% 25%, #fafafa 0% 50%) 50% / 50% 50%",
                border: "1px solid #18181b", display: "inline-block",
              }}
            />
            ÚLTIMA VUELTA
          </span>
        </div>
      )}

      {/* Aviso de fijar / salir, discreto para no competir con la bandera */}
      <div
        className="absolute inset-x-0 flex justify-center pointer-events-none"
        style={{ top: "calc(var(--uh) * 0.8)", zIndex: 3 }}
      >
        <span
          style={{
            fontSize: "clamp(9px, calc(var(--uw) * 1.4), 14px)",
            letterSpacing: "0.14em",
            fontWeight: 700,
            // Sobre un fondo de dos tonos este texto no se salva con contorno:
            // es chico y va atenuado a propósito. Se le pone una placa oscura
            // detrás, que es lo único que garantiza contraste, y se sube la
            // opacidad — sigue siendo discreto pero se lee.
            opacity: saliendo ? 1 : fondoMixto ? 0.92 : 0.45,
            color: oscuro && !fondoMixto ? "#111827" : "#ffffff",
            textShadow: fondoMixto ? "none" : haloDato,
            background: fondoMixto ? "rgba(0,0,0,0.6)" : undefined,
            padding: fondoMixto ? "3px 12px" : undefined,
            borderRadius: fondoMixto ? 999 : undefined,
          }}
        >
          {saliendo ? "SUELTA PARA SEGUIR · MANTÉN PARA SALIR"
            : "MANTÉN PRESIONADO PARA SALIR"}
        </span>
      </div>
      {/* Fila superior: posición en carrera y vuelta */}
      {gaps && (
        <div
          className="flex items-start justify-between"
          style={{ padding: "calc(var(--uh) * 3) calc(var(--uw) * 4) 0", color: colorDato, fontWeight: 800, letterSpacing: "-0.02em", ...contorno("3px") }}
        >
          {/* Sin categoría asignada o sin tiempo marcado todavía: "--". El
              piloto opera normal en pista, solo no tiene clasificación. */}
          <span style={{ fontSize: "clamp(22px, calc(var(--uw) * 4.6), 56px)" }}>Pos. {gaps.pos ?? "--"}</span>
          {/* Al cruzar su meta el dato queda congelado: hay que decirlo, o el
              piloto lee como vivo un número que ya no se mueve */}
          <span style={{ fontSize: "clamp(22px, calc(var(--uw) * 4.6), 56px)" }}>
            {gaps.fin ? "FINAL" : gaps.vu == null ? "LAP —" : `LAP ${String(gaps.vu).padStart(2, "0")}`}
          </span>
        </div>
      )}

      {/* Circuito flotante, levemente sobre el centro */}
      <div className="flex-1 flex items-center justify-center overflow-hidden" style={{ paddingBottom: "calc(var(--uh) * 2)" }}>
        {svg}
      </div>

      {/* Diferencias con los rivales, en las esquinas inferiores */}
      {gaps && (
        <div
          className="absolute inset-x-0 flex items-end justify-between pointer-events-none"
          style={{ bottom: "calc(var(--uh) * 3.5)", padding: "0 calc(var(--uw) * 4)", zIndex: 1 }}
        >
          <Dato valor={gaps.ad} tend={gaps.tendAd} alinear="left" />
          <Dato valor={gaps.at} tend={gaps.tendAt} alinear="right" />
        </div>
      )}

      {/* Texto inferior. Con bandera verde no se muestra nada: el color verde ya
          dice que la pista está habilitada, y el tilde con el texto solo tapaban
          espacio. En las demás banderas el texto es información de seguridad y
          se mantiene. */}
      <div className="flex flex-col items-center gap-1.5" style={{ paddingBottom: "calc(var(--uh) * 5)" }}>
        <div className="flex items-center gap-3.5" style={{ display: bandera === "verde" ? "none" : undefined }}>
          <span
            className="w-10 h-10 rounded-full border-2 flex items-center justify-center text-lg font-bold flex-shrink-0"
            style={{
              borderColor: oscuro ? "#111827" : "rgba(255,255,255,0.9)",
              color:       oscuro ? "#111827" : "#ffffff",
              textShadow:  oscuro ? "none" : fondoMixto ? haloDato : "0 2px 6px rgba(0,0,0,0.45)",
              ...(fondoMixto ? { WebkitTextStroke: "1.5px rgba(0,0,0,0.9)", paintOrder: "stroke fill" as const } : {}),
              // El aro blanco también se perdía sobre los cuadros claros
              boxShadow:   fondoMixto ? "0 0 0 2px rgba(0,0,0,0.75)" : undefined,
            }}
          >
            {icono}
          </span>
          <span
            className="text-2xl font-bold tracking-tight"
            style={{
              color:      oscuro ? "#111827" : "#ffffff",
              textShadow: oscuro ? "none" : fondoMixto ? haloDato : "0 2px 8px rgba(0,0,0,0.45)",
              ...(fondoMixto ? { WebkitTextStroke: "2px rgba(0,0,0,0.9)", paintOrder: "stroke fill" as const } : {}),
            }}
          >
            {texto}
          </span>
        </div>
        {esPersonal && (
          <span
            className="text-xs font-bold tracking-widest"
            style={{
              color:      oscuro ? "rgba(17,24,39,0.7)" : "rgba(255,255,255,0.85)",
              textShadow: oscuro ? "none" : fondoMixto ? haloDato : "0 1px 4px rgba(0,0,0,0.4)",
            }}
          >
            DIRIGIDA A TI
          </span>
        )}
      </div>
    </div>
  </div>
  );
}

function SpeedCard({
  geocercaCoords,
  recintoCoords = [],
  activo = true,
  onGPSChange,
  onGPSError,
}: {
  geocercaCoords: GeocercaCoords;
  recintoCoords?: GeocercaCoords;
  activo?: boolean;              // solo inicia watchPosition cuando el permiso ya está concedido
  onGPSChange?: (dentro: boolean | null, dentroRecinto: boolean | null, pos?: Coordenada) => void;
  onGPSError?: (code: number) => void;
}) {
  const [vel, setVel]             = useState(0);
  const [prec, setPrec]           = useState<number | null>(null);
  const [gpsOk, setGpsOk]         = useState(false);
  const [dentro, setDentro]       = useState<boolean | null>(null);
  const [dentroRecinto, setDentroRecinto] = useState<boolean | null>(null);
  const gpsHist             = useRef<[number, number][]>([]);

  // ── Refs para geocerca: evitan que el watchPosition se cancele
  //    y reinicie cada vez que llegan los datos de Supabase, lo que
  //    en iOS puede interrumpir el diálogo de permiso en nuevos dispositivos.
  const geocercaRef  = useRef<GeocercaCoords>(geocercaCoords);
  const recintoRef   = useRef<GeocercaCoords>(recintoCoords);
  const onGPSChangeRef = useRef(onGPSChange);
  const onGPSErrorRef  = useRef(onGPSError);
  useEffect(() => { geocercaRef.current  = geocercaCoords; }, [geocercaCoords]);
  useEffect(() => { recintoRef.current   = recintoCoords;  }, [recintoCoords]);
  useEffect(() => { onGPSChangeRef.current = onGPSChange;  }, [onGPSChange]);
  useEffect(() => { onGPSErrorRef.current  = onGPSError;   }, [onGPSError]);

  useEffect(() => {
    if (!activo) return;
    if (typeof navigator === "undefined" || !navigator.geolocation) return;

    let watchId: number | null = null;

    const startWatch = () => {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          setGpsOk(true);
          setVel(pos.coords.speed != null ? Math.round(pos.coords.speed * 3.6) : 0);
          setPrec(Math.round(pos.coords.accuracy));
          // Suavizado GPS: promedia las últimas 4 lecturas para reducir jitter
          gpsHist.current.push([pos.coords.latitude, pos.coords.longitude]);
          if (gpsHist.current.length > 4) gpsHist.current.shift();
          const lat = gpsHist.current.reduce((s, p) => s + p[0], 0) / gpsHist.current.length;
          const lng = gpsHist.current.reduce((s, p) => s + p[1], 0) / gpsHist.current.length;
          const pos2d = { lat, lng };
          const gc = geocercaRef.current;
          const rc = recintoRef.current;
          const nuevoDentro = geocercaDefinida(gc) ? puntoEnGeocerca(pos2d, gc) : null;
          const nuevoDentroRecinto = geocercaDefinida(rc) ? puntoEnGeocerca(pos2d, rc) : null;
          if (geocercaDefinida(gc)) setDentro(nuevoDentro);
          if (geocercaDefinida(rc))  setDentroRecinto(nuevoDentroRecinto);
          onGPSChangeRef.current?.(
            geocercaDefinida(gc) ? nuevoDentro : null,
            geocercaDefinida(rc) ? nuevoDentroRecinto : null,
            pos2d
          );
        },
        (err) => {
          setGpsOk(false);
          // code 1 = permiso denegado (el padre muestra el overlay de recuperación)
          onGPSErrorRef.current?.(err.code);
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 2000 }
      );
    };

    startWatch();

    // Reiniciar GPS cuando el usuario vuelve a la app desde Ajustes
    const onVisibility = () => {
      if (document.visibilityState === "visible") startWatch();
    };
    document.addEventListener("visibilitychange", onVisibility);

    // Reiniciar GPS si el usuario cambia el permiso de ubicación
    let permStatus: PermissionStatus | null = null;
    navigator.permissions?.query({ name: "geolocation" as PermissionName }).then((ps) => {
      permStatus = ps;
      ps.addEventListener("change", () => {
        if (ps.state === "granted") startWatch();
      });
    }).catch(() => {});

    return () => {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      document.removeEventListener("visibilitychange", onVisibility);
      permStatus?.removeEventListener("change", () => {});
    };
  }, [activo]); // ← Solo re-inicia cuando se concede el permiso; el resto va por refs

  return (
    <div className="bg-white border border-gray-200 rounded-2xl overflow-hidden">
      <div className="px-5 pt-4 pb-5">
        <p className="text-xs text-gray-400 uppercase tracking-widest mb-3 font-medium">Velocidad</p>
        <div className="flex items-end justify-between">
          <div className="flex items-baseline gap-2">
            <span className="text-7xl font-black text-gray-900 tabular-nums leading-none">{vel}</span>
            <span className="text-xl text-gray-400 font-medium pb-1">km/h</span>
          </div>
          <div className="flex flex-col items-end gap-2">
            <div className="flex items-center gap-1.5">
              <span className={`w-2 h-2 rounded-full flex-shrink-0 ${gpsOk ? "bg-green-500 animate-pulse" : "bg-gray-300"}`} />
              <span className="text-xs text-gray-500">
                {prec != null ? `GPS ±${prec}m` : "Sin GPS"}
              </span>
            </div>
            {(() => {
              // 2 zonas visibles: pista o boxes (el recinto se registra
              // internamente pero no se muestra)
              const enPista   = dentro === true;
              const verificando = dentro === null && dentroRecinto === null;

              return (
                <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold ${
                  verificando ? "bg-gray-100 text-gray-500"
                  : enPista   ? "bg-green-100 text-green-700"
                  : "bg-indigo-100 text-indigo-700"
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                    verificando ? "bg-gray-400"
                    : enPista   ? "bg-green-500"
                    : "bg-indigo-500"
                  }`} />
                  {/* Solo dos zonas visibles: pista o boxes. El dato del
                      recinto se registra pero no se muestra. */}
                  {verificando ? "Verificando..."
                   : enPista   ? "En pista"
                   : "Boxes"}
                </div>
              );
            })()}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Componente: Trazado SVG ───────────────────────────────────
function TrackSVG({
  trazado,
  bandera,
  sectores = [],
  height = 160,
  onTap,
}: {
  trazado: Coordenada[];
  bandera: string;
  sectores?: Sector[];
  height?: number;
  onTap?: () => void;
}) {
  const strokeColor: Record<string, string> = {
    roja: "#ef4444", amarilla: "#eab308", amarilla_doble: "#f59e0b",
    verde: "#22c55e", blanca: "#9ca3af", negra: "#6b7280",
    safety_car: "#f97316",
  };
  const glowColor: Record<string, string> = {
    roja: "rgba(239,68,68,0.3)", amarilla: "rgba(234,179,8,0.3)", amarilla_doble: "rgba(245,158,11,0.3)",
    verde: "rgba(34,197,94,0.2)", blanca: "rgba(156,163,175,0.15)", negra: "rgba(107,114,128,0.15)",
    safety_car: "rgba(249,115,22,0.3)",
  };
  const stroke = strokeColor[bandera] || strokeColor.verde;
  const glow   = glowColor[bandera]   || glowColor.verde;

  // Flag global tiene prioridad sobre sectores
  const globalOverride = bandera === "roja" || bandera === "amarilla" || bandera === "amarilla_doble" || bandera === "safety_car";
  const usarSectores   = sectores.length > 0 && !globalOverride;

  if (!trazado.length) {
    return (
      <button
        onClick={onTap}
        className="w-full rounded-2xl bg-gray-900 border border-gray-800 flex flex-col items-center justify-center gap-2 active:opacity-70 transition-opacity"
        style={{ height }}
      >
        <span className="text-4xl">🏁</span>
        <p className="text-gray-600 text-xs">Trazado no cargado</p>
        <p className="text-gray-700 text-xs">Importar KML desde panel admin</p>
      </button>
    );
  }

  const W = 340, H = height, PAD = 20;
  const lats = trazado.map(c => c.lat);
  const lngs = trazado.map(c => c.lng);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const dLat = maxLat - minLat || 0.0001;
  const dLng = maxLng - minLng || 0.0001;
  const scaleX = (W - PAD * 2) / dLng;
  const scaleY = (H - PAD * 2) / dLat;
  const scale  = Math.min(scaleX, scaleY);
  const offX   = (W - dLng * scale) / 2;
  const offY   = (H - dLat * scale) / 2;

  const toX = (lng: number) => offX + (lng - minLng) * scale;
  const toY = (lat: number) => H - offY - (lat - minLat) * scale;

  const fullPath = trazado
    .map((c, i) => `${i === 0 ? "M" : "L"} ${toX(c.lng).toFixed(1)} ${toY(c.lat).toFixed(1)}`)
    .join(" ");

  const sectorPath = (inicio: number, fin: number) =>
    sectorSlice(trazado, inicio, fin)
      .map((c, i) => `${i === 0 ? "M" : "L"} ${toX(c.lng).toFixed(1)} ${toY(c.lat).toFixed(1)}`)
      .join(" ");

  const sx = toX(trazado[0].lng);
  const sy = toY(trazado[0].lat);

  return (
    <button
      onClick={onTap}
      className="w-full rounded-2xl bg-gray-950 border border-gray-800 overflow-hidden active:opacity-80 transition-opacity text-left"
    >
      <div className="flex items-center justify-between px-4 pt-3 pb-1">
        <span className="text-xs text-gray-600 uppercase tracking-widest font-medium">Circuito</span>
        {onTap && <span className="text-xs text-gray-700">Toca para ampliar →</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height }}>
        {/* Fondo oscuro del trazado */}
        <path d={fullPath} fill="none" stroke="#1f2937" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" />

        {usarSectores ? (
          /* Sectores coloreados individualmente */
          sectores.map(s => {
            const sc = strokeColor[s.bandera] || strokeColor.verde;
            const gc = glowColor[s.bandera]   || glowColor.verde;
            const sp = sectorPath(s.punto_inicio, s.punto_fin);
            return (
              <g key={s.id}>
                <path d={sp} fill="none" stroke={gc} strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
                <path d={sp} fill="none" stroke={sc} strokeWidth="3"  strokeLinecap="round" strokeLinejoin="round" />
              </g>
            );
          })
        ) : (
          /* Trazado completo con color global */
          <>
            <path d={fullPath} fill="none" stroke={glow}   strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
            <path d={fullPath} fill="none" stroke={stroke} strokeWidth="3"  strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}

        {/* Meta */}
        <circle cx={sx.toFixed(1)} cy={sy.toFixed(1)} r="5" fill={stroke} />
        <circle cx={sx.toFixed(1)} cy={sy.toFixed(1)} r="9" fill="none" stroke={stroke} strokeWidth="1.5" opacity="0.4" />
      </svg>
    </button>
  );
}

// ── Componente: Generador QR ──────────────────────────────────
function QRGenerator({ pilotoId }: { pilotoId?: string }) {
  const [token, setToken] = useState<string | null>(null);
  const [generando, setGenerando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generar = async () => {
    setGenerando(true); setError(null); setToken(null);
    try {
      const t = await generarQRToken(pilotoId);
      setToken(t);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al generar QR");
    } finally {
      setGenerando(false);
    }
  };

  useEffect(() => { generar(); }, []);

  return (
    <div className="flex flex-col items-center gap-3">
      {error && (
        <div className="bg-red-950 border border-red-800 rounded-xl px-4 py-3 text-sm text-red-400 text-center w-full">
          {error}
        </div>
      )}
      {token ? (
        <>
          <div className="bg-white p-4 rounded-2xl shadow-lg">
            <QRCode value={token} size={200} />
          </div>
          <button
            onClick={generar}
            disabled={generando}
            className="border border-gray-700 text-gray-400 text-sm px-4 py-2 rounded-xl hover:bg-gray-900 transition disabled:opacity-50"
          >
            {generando ? "Generando..." : "🔄 Nuevo QR"}
          </button>
        </>
      ) : (
        <button
          onClick={generar}
          disabled={generando}
          className="bg-white text-black px-6 py-3 rounded-xl text-sm font-bold hover:opacity-90 transition disabled:opacity-50"
        >
          {generando ? "Generando..." : "📱 Generar QR de acceso"}
        </button>
      )}
    </div>
  );
}

// ── Icono QR SVG ──────────────────────────────────────────────
function QRIcon({ size = 26, color = "black" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <rect x="2"  y="2"  width="9" height="9" rx="1.5" />
      <rect x="4"  y="4"  width="5" height="5" rx="0.5" fill="white" />
      <rect x="13" y="2"  width="9" height="9" rx="1.5" />
      <rect x="15" y="4"  width="5" height="5" rx="0.5" fill="white" />
      <rect x="2"  y="13" width="9" height="9" rx="1.5" />
      <rect x="4"  y="15" width="5" height="5" rx="0.5" fill="white" />
      <rect x="13" y="13" width="4" height="4" rx="0.5" />
      <rect x="19" y="13" width="3" height="3" rx="0.5" />
      <rect x="13" y="19" width="3" height="3" rx="0.5" />
      <rect x="18" y="18" width="4" height="4" rx="0.5" />
    </svg>
  );
}

// ── Tipos de mensajes del director ───────────────────────────
interface MensajePiloto {
  id: string;
  tipo: "info" | "warning" | "danger";
  texto: string;
  created_at: string;
}

// ── "Deshacer texto escrito" (iOS) ────────────────────────────
// Agitar el teléfono en pista abre la alerta de deshacer de iOS, que roba el
// foco y hace que iOS suelte el Wake Lock (de ahí que la pantalla terminara
// bloqueándose). No existe API web para apagar el gesto — solo el ajuste del
// teléfono (Accesibilidad → Tocar → Agitar para deshacer) o un wrapper nativo.
// Lo que sí se puede es dejar VACÍA la pila de deshacer de WebKit: sin pasos
// de tecleo guardados (login, registro, edición de perfil) iOS no tiene qué
// ofrecer y no muestra la alerta.
function vaciarPilaDeshacer() {
  if (typeof document === "undefined") return;
  // Nunca vaciar con un campo en foco: el undo revertiría lo que se está tipeando.
  const activo = document.activeElement as HTMLElement | null;
  if (activo && (activo.tagName === "INPUT" || activo.tagName === "TEXTAREA" || activo.isContentEditable)) return;
  try {
    const doc = document as Document & {
      queryCommandEnabled?: (c: string) => boolean;
      execCommand?: (c: string) => boolean;
    };
    if (!doc.execCommand) return;
    // queryCommandEnabled("undo") es false cuando la pila quedó vacía → corta sola.
    for (let i = 0; i < 100; i++) {
      if (doc.queryCommandEnabled && !doc.queryCommandEnabled("undo")) break;
      if (!doc.execCommand("undo")) break;
    }
  } catch { /* navegador sin execCommand heredado: nada que hacer */ }
}

// Ancho del corredor alrededor del trazado dentro del cual un cruce de meta
// cuenta, en metros. Los autos de la carrera del 9 ago iban hasta 28 m del eje,
// así que 45 da margen sin llegar a tomar el pit lane como pista.
// ── Ahorro de batería en modo conducción ─────────────────────
// Los teléfonos los monta la organización y quedan encendidos todo el día. Una
// pantalla a brillo alto con fondo de bandera a pantalla completa es el peor
// caso para una OLED, así que tras un rato detenido se cubre con negro: en OLED
// un píxel negro está apagado de verdad.
//
// NO se suelta el bloqueo de pantalla: si el sistema apagara la pantalla, el
// teléfono se bloquearía, la app quedaría suspendida y el GPS se detendría. No
// habría forma de despertar. La pantalla sigue encendida mostrando negro.
const DESPERTAR_KMH = 5;
const REPOSO_MS = 5 * 60_000;
// Mientras duerme el auto está detenido y su posición no cambia: emitirla una
// vez por segundo es gastar radio sin informar nada. Se baja a 5 s, que queda
// holgado bajo los 20 s con que el panel marca "sin señal".
const EMISION_DORMIDO_MS = 5_000;

/**
 * Qué fracción del circuito hay que haber recorrido de verdad para que un paso
 * por meta cuente como vuelta. Reemplaza al mínimo por TIEMPO, que era un
 * número a mano por circuito y estaba mal en cuanto el circuito cambiaba.
 *
 * El 19-12-2026 en un kartódromo de 417 m quedó en evidencia: el mínimo era de
 * 40 s y las vueltas reales duraban entre 34 y 51 s, así que el umbral cayó en
 * medio del reparto. Tres vueltas buenas —39, 39 y 34 s— se descartaron, y
 * como el reloj no avanza al descartar, la vuelta siguiente se reportó con la
 * suma de las dos: una vuelta de 82 s que eran 39 + 43.
 *
 * Los metros no necesitan configuración: salen del largo del trazado, que la
 * app ya conoce. Sobre los datos de ese día la separación es limpia — las
 * vueltas reales recorrieron entre 330 y 483 m, y los cruces falsos entre 106
 * y 279 m—, así que el 70% deja un hueco cómodo entre unas y otros.
 */
const FRACCION_VUELTA_MIN = 0.7;

/**
 * Pasos más cortos que esto no suman: son el temblor del GPS de un auto
 * detenido, no movimiento. A 1 Hz un auto sobre 11 km/h siempre lo supera.
 */
const PASO_MIN_M = 3;

// ── Marcha blanca: trámites de ingreso ocultos ───────────────
// Los términos y condiciones y la prueba de conocimientos son buenas ideas y se
// van a usar, pero para las pruebas en pista solo estorban: crear una cuenta
// tiene que tomar segundos, no pasos.
//
// Con esto en false se ocultan los dos pasos y se da todo por aceptado. El
// código de ambos queda entero y sin tocar: volver a exigirlos es poner true.
//
// A propósito NO se marca la prueba como aprobada en la base. Nadie la rindió,
// y si quedara escrita, al reactivar esto los pilotos de hoy nunca la verían.
const TRAMITES_INGRESO = false;

const CORREDOR_META_M = 45;

// ── Consulta de sesión activa: cada cuánto y cuándo rendirse ──
// El teléfono pregunta cada tanto si su sesión sigue abierta. El intervalo
// lleva un azar encima para que los teléfonos NO pregunten todos en el mismo
// instante: alineados, un solo tropiezo de la base los golpea a todos juntos.
const POLL_SESION_MS = 8_000;
const POLL_SESION_AZAR_MS = 4_000;   // queda entre 8 y 12 s
// Respuestas válidas y seguidas sin sesión activa que hacen falta para apagar
// el GPS. Una sola respuesta rara no puede dejar a un piloto sin cronometraje.
const CONFIRMACIONES_CIERRE = 3;

// ── Hora de una lectura del GPS, saneada ──────────────────────
// pos.timestamp no es confiable en todos los aparatos: algunos reportan el
// tiempo desde que arrancó el teléfono en vez de la hora real. Con un valor así
// la vuelta se guardaría fechada en 1970, y un valor fuera de rango hace que
// toISOString() TIRE UNA EXCEPCIÓN — lo que cortaría el detector de cruces en
// pleno giro. Fuera de una ventana sensata, se usa la hora del sistema.
function msValido(ts: number | undefined): number {
  return typeof ts === "number" && Number.isFinite(ts) && ts > 1e12 && ts < 4e12
    ? ts
    : Date.now();
}

// ── Componente principal ──────────────────────────────────────
export default function Home() {

  // ── Estados existentes (sin cambios) ──
  const [stage, setStage]             = useState<Stage>("login");
  const [subTab, setSubTab]           = useState<"prueba" | "reglamento">("prueba");
  const [regPaso, setRegPaso]         = useState(1);
  const [autos, setAutos]             = useState([{ id: 1, marca: "", modelo: "" }]);
  const [respuestas, setRespuestas]   = useState<(number | null)[]>(new Array(PREGUNTAS.length).fill(null));
  const [evaluado, setEvaluado]       = useState(false);
  const [aprobado, setAprobado]       = useState(false);
  const [estadoPiloto, setEstadoPiloto] = useState<EstadoPiloto>("deshabilitado");
  const [checks, setChecks]           = useState([false, false, false]);
  const [pilotoData, setPilotoData]   = useState<any>(null);
  const [loading, setLoading]         = useState(false);
  const [error, setError]             = useState("");
  const [loginEmail, setLoginEmail]   = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [regNombre, setRegNombre]     = useState("");
  const [regRut, setRegRut]           = useState("");
  const [regEmail, setRegEmail]       = useState("");
  const [regTelefono, setRegTelefono] = useState("");
  const [regPassword, setRegPassword] = useState("");

  // ── Estados nuevos para vista app rediseñada ──
  const [secView, setSecView]         = useState<SecView>("main");
  const [showQRModal, setShowQRModal] = useState(false);
  const [showFullTrack, setShowFullTrack] = useState(false);
  const [estadoPista, setEstadoPista] = useState<{ bandera: string; sector?: string; mensaje?: string }>({ bandera: "verde" });
  const [trazado, setTrazado]         = useState<Coordenada[]>([]);
  const [geocerca, setGeocerca]       = useState<GeocercaCoords>([]);    // pista
  const [geocercaRecinto, setGeocercaRecinto] = useState<GeocercaCoords>([]); // recinto
  const [sectores, setSectores]       = useState<Sector[]>([]);
  // Modo conducción FIJO. En curva la fuerza lateral engaña al acelerómetro y
  // iOS gira la pantalla solo: si el pizarrón dependiera de la orientación, se
  // caería en cada curva. Una vez fijado, la orientación deja de importar.
  const [modoFijo, setModoFijo] = useState(false);

  // ── Evento activo ──────────────────────────────────────────────
  const [eventoActivo, setEventoActivo]       = useState<EventoActivo | null>(null);
  const [campeonatosDisp, setCampeonatosDisp] = useState<CampeonatoItem[]>([]);
  const [fechasDisp, setFechasDisp]           = useState<FechaItem[]>([]);
  const [misInscripciones, setMisInscripciones] = useState<InscripcionItem[]>([]);
  const [selectedCampId, setSelectedCampId]   = useState<string | null>(null);
  const [eventView, setEventView]             = useState<"campeonatos" | "fechas">("campeonatos");
  const [inscribiendo, setInscribiendo]       = useState<string | null>(null); // fechaId en proceso
  const [modalPago, setModalPago]             = useState<{ fechaNombre: string } | null>(null);

  // GPS levantado desde SpeedCard para usarlo en el semáforo del header
  const [gpsEnPista,    setGpsEnPista]    = useState<boolean | null>(null);
  const [gpsEnRecinto,  setGpsEnRecinto]  = useState<boolean | null>(null);

  // ── Permiso de ubicación ──────────────────────────────────────
  // "checking": consultando estado inicial
  // "prompt":   falta pedirlo → overlay con botón (el diálogo de iOS
  //             disparado por un toque del usuario es lo confiable)
  // "granted":  concedido → SpeedCard y envío a Supabase pueden partir
  // "denied":   denegado → overlay con instrucciones de recuperación
  const [gpsPermiso, setGpsPermiso]   = useState<"checking" | "prompt" | "granted" | "denied">("checking");
  // ── Por qué un booleano y no el estado completo ───────────────
  // El ciclo de GPS depende de ESTO, no de `gpsPermiso`. El estado tiene
  // cuatro valores y el observador de permisos del navegador lo reescribe por
  // su cuenta; cada cambio entre "checking", "prompt" y "denied" volvía a
  // montar el ciclo entero: apagaba el GPS, lo volvía a encender, y de paso
  // soltaba todo lo que el ciclo sostiene. El 19-12-2026 en Codegua quedó
  // registrado en eventos_cliente: teléfonos encendiendo y apagando el GPS
  // cada pocos segundos durante la jornada.
  //
  // Al ciclo solo le importa una cosa: si hay permiso o no. Así solo se
  // reinicia cuando eso cambia de verdad.
  const gpsConcedido = gpsPermiso === "granted";
  const [gpsPidiendo, setGpsPidiendo] = useState(false);

  useEffect(() => {
    if (stage !== "app") return;
    if (typeof navigator === "undefined" || !navigator.geolocation) return;

    let status: PermissionStatus | null = null;
    let cancelado = false;
    const aplicar = (state: string) => {
      if (cancelado) return;
      setGpsPermiso(state === "granted" ? "granted" : state === "denied" ? "denied" : "prompt");
    };
    // Safari sin Permissions API: si este dispositivo ya concedió antes
    // (flag local), watchPosition parte sin diálogo; si falla con code 1
    // el onGPSError lo baja a "denied".
    const fallback = () => aplicar(localStorage.getItem("gps_permiso_ok") ? "granted" : "prompt");

    if (navigator.permissions?.query) {
      navigator.permissions.query({ name: "geolocation" as PermissionName })
        .then((s) => { status = s; aplicar(s.state); s.onchange = () => aplicar(s.state); })
        .catch(fallback);
    } else {
      fallback();
    }
    return () => { cancelado = true; if (status) status.onchange = null; };
  }, [stage]);

  const solicitarGPS = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return;
    setGpsPidiendo(true);
    navigator.geolocation.getCurrentPosition(
      () => {
        localStorage.setItem("gps_permiso_ok", "1");
        setGpsPidiendo(false);
        setGpsPermiso("granted");
      },
      (err) => {
        setGpsPidiendo(false);
        if (err.code === 1) {
          localStorage.removeItem("gps_permiso_ok");
          setGpsPermiso("denied");
        } else {
          // code 2/3 = permiso concedido pero aún sin señal:
          // dejar pasar, el watchPosition sigue intentando solo
          localStorage.setItem("gps_permiso_ok", "1");
          setGpsPermiso("granted");
        }
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
    );
  };

  // ── Task #58: jerarquía de banderas ──
  const [banderaPersonal, setBanderaPersonal] = useState<string | null>(null);
  // Diferencias con los rivales, calculadas por el panel y repartidas a 1 Hz
  const [misGaps, setMisGaps] = useState<(GapsPiloto & { tendAd: number; tendAt: number }) | null>(null);
  // Autos detenidos en pista, para marcarlos con la bandera roja puesta
  const [detenidos, setDetenidos] = useState<{ lat: number; lng: number }[]>([]);
  // Carrera iniciada pero sin largada marcada: los autos están dando la vuelta
  // de formación detrás del pace car. La pista NO está libre todavía.
  const [enFormacion, setEnFormacion] = useState(false);

  // ── Pantalla en reposo (solo modo conducción) ──────────────
  // El auto lleva rato detenido: se cubre la pantalla con negro para ahorrar
  // batería. Despierta sola al moverse, o con un toque.
  const [pantallaDormida, setPantallaDormida] = useState(false);
  const dormidaRef     = useRef(false);
  const conduccionRef  = useRef(false);
  const ultimoMovRef   = useRef(Date.now());
  useEffect(() => { dormidaRef.current = pantallaDormida; }, [pantallaDormida]);
  const despertarPantalla = useCallback(() => {
    ultimoMovRef.current = Date.now();
    dormidaRef.current = false;
    setPantallaDormida(false);
  }, []);
  // `t` no es decorativo: sin él la posición no vence nunca y el teléfono se
  // cree en el último sector conocido para siempre. Ver docs/PLAN_ADVERTENCIAS.md
  const [posPiloto, setPosPiloto] = useState<{ lat: number; lng: number; dentro: boolean | null; t: number } | null>(null);
  // El vencimiento lo lleva un reloj propio, no el render. Dos razones: si el
  // GPS se apaga nada vuelve a renderizar, así que la posición vieja seguiría
  // pasando por buena; y mirar la hora durante el render haría impuro el
  // componente.
  const posPilotoRef = useRef<typeof posPiloto>(null);
  useEffect(() => { posPilotoRef.current = posPiloto; }, [posPiloto]);
  const [posicionVencida, setPosicionVencida] = useState(true);
  useEffect(() => {
    const id = setInterval(() => {
      const p = posPilotoRef.current;
      const vencida = !p || Date.now() - p.t > FRESCURA_POS_MS;
      setPosicionVencida(vencida);
      // ── La pantalla solo duerme mientras SE SABE que el auto está quieto ──
      //
      // El reposo se decide dentro del callback del GPS: llega una posición
      // con velocidad cero y, a los REPOSO_MS, la pantalla se apaga; llega una
      // con velocidad y despierta. El agujero es que si dejan de llegar
      // posiciones no llega ninguna de las dos cosas, y la pantalla se queda
      // negra para siempre aunque el auto arranque.
      //
      // Pasó en Codegua el 19-12-2026: con el ciclo de GPS reiniciándose, unos
      // pilotos salieron a pista con la pantalla apagada y sin forma de
      // enterarse de que no estaban viendo las banderas.
      //
      // Una pantalla encendida con un dato viejo y su aviso al lado es mucho
      // mejor que una pantalla negra: la primera el piloto la puede leer y
      // desconfiar, la segunda no le dice nada. Así que si la posición venció,
      // se despierta y no se vuelve a dormir hasta que vuelvan a llegar
      // posiciones diciendo que está quieto.
      if (vencida && dormidaRef.current) despertarPantalla();
    }, 1_000);
    return () => clearInterval(id);
  }, [despertarPantalla]);

  // ── Si la app se cae, que quede constancia ───────────────────
  //
  // El 19-12-2026 en Codegua, a las 14:58:33, diez teléfonos de pilotos se
  // desmontaron en el MISMO segundo y ninguno volvió a arrancar el GPS. El
  // registro dice qué pasó —"la pantalla del piloto se desmontó"— pero no por
  // qué, así que quedamos otra vez con el síntoma y sin la causa.
  //
  // Esto es un oyente pasivo: no envuelve nada, no puede cambiar lo que se
  // dibuja y no puede fallar hacia la app. Solo anota. La próxima vez que
  // pase, el motivo va a estar en eventos_cliente junto a la hora.
  useEffect(() => {
    const anotar = (motivo: string, detalle: Record<string, unknown>) => {
      try { registrarEventoCliente("error", motivo.slice(0, 200), detalle); } catch { /* nunca estorbar */ }
    };
    const onError = (e: ErrorEvent) => anotar(e.message || "error sin mensaje", {
      archivo: e.filename ?? null,
      linea: e.lineno ?? null,
      stack: e.error?.stack ? String(e.error.stack).slice(0, 600) : null,
    });
    const onRechazo = (e: PromiseRejectionEvent) => {
      const r = e.reason as { message?: string; stack?: string } | undefined;
      anotar("promesa sin atrapar: " + (r?.message ?? String(e.reason)), {
        stack: r?.stack ? String(r.stack).slice(0, 600) : null,
      });
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRechazo);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRechazo);
    };
  }, []);

  // ── Prueba de conocimientos POR CAMPEONATO ─────────────────────
  // Se rinde la primera vez que el piloto entra a un evento de cada
  // campeonato (no al registrarse). pendingEvento guarda a dónde iba
  // el piloto para continuar automáticamente después de aprobar.
  const [pruebasCampeonato, setPruebasCampeonato] = useState<Set<string>>(new Set());
  const [pendingEvento, setPendingEvento] = useState<{ insc: InscripcionItem; fecha: FechaItem; campNombre: string } | null>(null);

  const cargarPruebasCampeonato = async (pilotoId: string) => {
    try {
      const { data } = await supabase
        .from("pruebas_piloto")
        .select("campeonato_id")
        .eq("piloto_id", pilotoId);
      setPruebasCampeonato(new Set((data || []).map((r: any) => r.campeonato_id)));
    } catch { setPruebasCampeonato(new Set()); }
  };

  const registrarPruebaCampeonato = async (pilotoId: string, campeonatoId: string) => {
    try {
      await supabase.from("pruebas_piloto").upsert(
        { piloto_id: pilotoId, campeonato_id: campeonatoId },
        { onConflict: "piloto_id,campeonato_id" },
      );
      setPruebasCampeonato(prev => new Set(prev).add(campeonatoId));
    } catch { /* tabla sin migrar: no bloquear el acceso */ }
  };

  // Tras aprobar la prueba: si venía entrando a un evento, continuar directo
  const continuarTrasPrueba = () => {
    if (pendingEvento) {
      const pe = pendingEvento;
      setPendingEvento(null);
      setSecView("main");
      setEventoActivo({
        inscripcionId:    pe.insc.id,
        fechaId:          pe.fecha.id,
        campeonatoNombre: pe.campNombre,
        fechaNombre:      pe.fecha.nombre,
        tipo:             pe.fecha.tipo,
        estadoInsc:       pe.insc.estado,
      });
      setStage("app");
    } else {
      setStage("eventos");
    }
  };

  // ── Perfil: edición de contacto, autos y estadísticas ──────────
  const [authEmail, setAuthEmail]     = useState<string>("");
  useEffect(() => {
    // El correo del piloto vive en Supabase Auth, no en la tabla pilotos
    supabase.auth.getUser().then(({ data }) => setAuthEmail(data.user?.email || ""));
  }, [stage]);
  const [editCampo, setEditCampo]     = useState<null | "correo" | "telefono">(null);
  const [valorCampo, setValorCampo]   = useState("");
  const [msgPerfil, setMsgPerfil]     = useState<string | null>(null);
  const [showFormAuto, setShowFormAuto] = useState(false);
  const [autoMarca, setAutoMarca]     = useState("");
  const [autoModelo, setAutoModelo]   = useState("");
  const [statsPerfil, setStatsPerfil] = useState<{
    eventos: number; minutos: number; km: number; velMax: number;
    porAuto: Array<{ vehiculo_id: string | null; km: number; minutos: number }>;
  } | null>(null);

  const cargarStatsPerfil = async (pilotoId: string) => {
    try {
      const { data: hist } = await supabase
        .from("historial_pista")
        .select("vehiculo_id, minutos, km, vel_max")
        .eq("piloto_id", pilotoId);
      const { count } = await supabase
        .from("inscripciones")
        .select("id", { count: "exact", head: true })
        .eq("piloto_id", pilotoId)
        .in("estado", ["en_pista", "finalizado"]);
      const rows = hist || [];
      const porAutoMap = new Map<string | null, { km: number; minutos: number }>();
      let minutos = 0, km = 0, velMax = 0;
      for (const r of rows as any[]) {
        minutos += r.minutos || 0;
        km      += Number(r.km) || 0;
        velMax   = Math.max(velMax, r.vel_max || 0);
        const key = r.vehiculo_id ?? null;
        const acc = porAutoMap.get(key) || { km: 0, minutos: 0 };
        acc.km += Number(r.km) || 0; acc.minutos += r.minutos || 0;
        porAutoMap.set(key, acc);
      }
      setStatsPerfil({
        eventos: count || 0,
        minutos, km: Math.round(km * 10) / 10, velMax,
        porAuto: Array.from(porAutoMap.entries()).map(([vehiculo_id, v]) => ({ vehiculo_id, ...v })),
      });
    } catch {
      // historial_pista sin migrar: mostrar todo en cero
      setStatsPerfil({ eventos: 0, minutos: 0, km: 0, velMax: 0, porAuto: [] });
    }
  };

  const guardarCampoPerfil = async () => {
    if (!pilotoData?.id || !editCampo) return;
    const valor = valorCampo.trim();
    if (!valor) return;
    if (editCampo === "correo") {
      // El correo vive en Supabase Auth (pilotos no tiene columna email)
      const { error } = await supabase.auth.updateUser({ email: valor });
      if (error) { setMsgPerfil(`No se pudo cambiar el correo: ${error.message}`); return; }
      setMsgPerfil("Te enviamos un correo de confirmación a la nueva dirección. El cambio se aplica al confirmarlo.");
    } else {
      await supabase.from("pilotos").update({ telefono: valor }).eq("id", pilotoData.id);
      setMsgPerfil("Teléfono actualizado.");
    }
    setEditCampo(null);
    getPiloto().then(d => { if (d) setPilotoData(d); });
    setTimeout(() => setMsgPerfil(null), 5000);
  };

  const guardarAutoNuevo = async () => {
    if (!pilotoData?.id || !autoMarca.trim() || !autoModelo.trim()) return;
    await agregarVehiculo(pilotoData.id, autoMarca.trim(), autoModelo.trim());
    setAutoMarca(""); setAutoModelo(""); setShowFormAuto(false);
    getPiloto().then(d => { if (d) setPilotoData(d); });
  };

  const toggleAutoActivo = async (vehiculoId: string) => {
    if (!pilotoData?.id) return;
    const nuevo = (pilotoData as any)?.vehiculo_activo_id === vehiculoId ? null : vehiculoId;
    await supabase.from("pilotos").update({ vehiculo_activo_id: nuevo }).eq("id", pilotoData.id);
    getPiloto().then(d => { if (d) setPilotoData(d); });
  };

  // Cargar estadísticas al entrar a Perfil
  useEffect(() => {
    if (secView === "perfil" && pilotoData?.id) cargarStatsPerfil(pilotoData.id);
  }, [secView, pilotoData?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Estados de mensajes del director ──
  const [mensajeActivo, setMensajeActivo] = useState<MensajePiloto | null>(null);
  const mensajeDismissRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Cargar sesión al montar ──
  useEffect(() => {
    getPiloto().then((data) => {
      if (data) {
        setPilotoData(data);
        setEstadoPiloto(!TRAMITES_INGRESO || data.prueba_aprobada ? "habilitado" : "deshabilitado");
        // Si no aprobó la prueba va directo a prueba; si sí aprobó va a seleccionar evento
        // Directo a eventos: Perfil y Reglas disponibles sin evento;
        // la prueba se rinde al entrar a un campeonato por primera vez
        setStage("eventos"); cargarCampeonatos(); cargarMisInscripciones(data.id); cargarPruebasCampeonato(data.id);
      }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Realtime: actualizar inscripciones cuando el admin cambia el estado ──
  useEffect(() => {
    if (stage !== "eventos" || !pilotoData?.id) return;
    const pilotoId = pilotoData.id;
    // Polling cada 6s como backup al Realtime
    const poll = setInterval(() => cargarMisInscripciones(pilotoId), 6000);
    const ch = supabase.channel("piloto-inscripciones-watch")
      .on("postgres_changes", {
        event: "UPDATE", schema: "public", table: "inscripciones",
        filter: `piloto_id=eq.${pilotoId}`,
      }, () => { cargarMisInscripciones(pilotoId); })
      .subscribe();
    return () => { clearInterval(poll); supabase.removeChannel(ch); };
  }, [stage, pilotoData?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Carga campeonatos y inscripciones del piloto ───────────────
  // En todas estas cargas: una consulta que falla NO significa "no hay nada".
  // Si se vacía la lista, el piloto ve que no hay campeonatos o que no está
  // inscrito en ninguna fecha, que es mentira y lo manda a inscribirse de
  // nuevo. Ante un error se deja lo que ya estaba en pantalla.
  const cargarCampeonatos = async () => {
    const { data, error } = await supabase
      .from("campeonatos").select("id, nombre, temporada, descripcion")
      .eq("activo", true).order("temporada", { ascending: false });
    if (error) return;
    setCampeonatosDisp(data || []);
  };

  const cargarFechas = async (campId: string) => {
    const cols = "id, nombre, fecha_evento, autodromo, trazado, cupos_max, estado, tipo, campeonato_id";
    const query = (sel: string) => supabase
      .from("fechas_evento")
      .select(sel)
      .eq("campeonato_id", campId)
      .in("estado", ["borrador", "abierto"])
      .order("fecha_evento");

    // Compatibilidad: si task-inscripcion-libre-migration aún no se corrió,
    // recargar sin esa columna para no dejar al piloto sin fechas
    let { data, error } = await query(`${cols}, inscripcion_libre`);
    if (error && /inscripcion_libre/i.test(error.message)) {
      ({ data, error } = await query(cols));
    }
    if (error) return;
    setFechasDisp((data || []) as unknown as FechaItem[]);
  };

  const cargarMisInscripciones = async (pilotoId: string) => {
    const { data, error } = await supabase
      .from("inscripciones")
      .select("id, fecha_id, estado, pago_estado")
      .eq("piloto_id", pilotoId);
    if (error) return;
    setMisInscripciones(data || []);
  };

  const inscribirseEnFecha = async (fecha: FechaItem, campNombre: string) => {
    if (!pilotoData?.id) return;
    setInscribiendo(fecha.id);
    // Marcha blanca: la fecha marcada como libre auto-confirma la inscripción,
    // saltando la aprobación del admin. El pago queda "pendiente" a propósito —
    // nadie pagó, y el panel debe seguir mostrándolo así.
    const estado = fecha.inscripcion_libre ? "confirmado" : "solicitado";
    const { data, error } = await supabase.from("inscripciones").insert({
      piloto_id:    pilotoData.id,
      fecha_id:     fecha.id,
      campeonato_id: fecha.campeonato_id,
      estado,
      pago_estado:  "pendiente",
    }).select().single();
    if (!error && data) {
      setMisInscripciones(prev => [...prev, { id: data.id, fecha_id: fecha.id, estado, pago_estado: "pendiente" }]);
    }
    setInscribiendo(null);
  };

  const entrarAlEvento = (insc: InscripcionItem, fecha: FechaItem, campNombre: string) => {
    // Prueba POR CAMPEONATO: si este campeonato aún no está aprobado,
    // rendir la prueba primero y luego continuar automáticamente al evento
    if (TRAMITES_INGRESO && fecha.campeonato_id && !pruebasCampeonato.has(fecha.campeonato_id)) {
      setPendingEvento({ insc, fecha, campNombre });
      setStage("prueba");
      return;
    }
    setSecView("main");
    setEventoActivo({
      inscripcionId:    insc.id,
      fechaId:          fecha.id,
      campeonatoNombre: campNombre,
      fechaNombre:      fecha.nombre,
      tipo:             fecha.tipo,
      estadoInsc:       insc.estado,
    });
    setStage("app");
  };

  // ── Relectura de respaldo de las banderas ────────────────────
  // El tiempo real es el camino rápido; esto es la red. Devuelve true SOLO si
  // las dos lecturas salieron bien: media verdad no confirma contacto, y
  // confirmar de más es exactamente lo que no puede pasar acá.
  const releerBanderas = useCallback(async () => {
    const [est, sec] = await Promise.all([
      supabase.from("estado_pista").select("*").eq("activo", true).single(),
      supabase.from("sectores_pista").select("*").order("orden"),
    ]);
    if (est.error || sec.error) return false;
    const e = est.data as { bandera?: string; sector?: string; mensaje?: string } | null;
    if (e) {
      setEstadoPista(prev =>
        prev.bandera === (e.bandera || "verde") && prev.sector === e.sector && prev.mensaje === e.mensaje
          ? prev
          : { bandera: e.bandera || "verde", sector: e.sector, mensaje: e.mensaje });
    }
    const s = sec.data as Sector[] | null;
    if (s) setSectores(prev => (JSON.stringify(prev) === JSON.stringify(s) ? prev : s));
    return true;
  }, []);

  // ── ¿Está viendo el estado vigente, o no lo sabe? ────────────
  // La pizarra deja de ser función de `bandera` y pasa a serlo de
  // (bandera, hace cuánto lo confirmé). Ver lib/contacto.ts
  const { contacto, reportarCanal, confirmar } = useContactoPista({
    activo: stage === "app" && !!eventoActivo?.fechaId,
    releer: releerBanderas,
  });

  // A qué piloto y a qué fecha pertenece lo que este teléfono registre
  useEffect(() => {
    fijarContextoDiagnostico(eventoActivo?.fechaId ?? null, pilotoData?.id ?? null);
  }, [eventoActivo?.fechaId, pilotoData?.id]);

  // Perder y recuperar el contacto queda anotado. Es lo que permite responder
  // después la pregunta que hoy no tiene respuesta: ¿este piloto estuvo sin ver
  // banderas, cuándo y por cuánto rato?
  const contactoPrevioRef = useRef(true);
  useEffect(() => {
    if (stage !== "app" || !eventoActivo?.fechaId) return;
    if (contactoPrevioRef.current === contacto.hay) return;
    contactoPrevioRef.current = contacto.hay;
    registrarEventoCliente(
      "contacto",
      contacto.hay ? "recuperado" : "perdido",
      contacto.haceMs != null ? { sinConfirmarMs: contacto.haceMs } : undefined,
    );
  }, [contacto.hay]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Cargar trazado y estado de pista al entrar a la app ──
  useEffect(() => {
    if (stage !== "app") return;

    // El piloto debe ver el circuito de SU evento (fechas_evento.circuito_id),
    // el mismo que ve el admin. Fallback: trazado/geocercas globales si la
    // fecha no tiene circuito asignado o la migración aún no se corre.
    const cargarPistaDelEvento = async () => {
      try {
        if (eventoActivo?.fechaId) {
          const { data: f } = await supabase
            .from("fechas_evento")
            .select("circuito_id")
            .eq("id", eventoActivo.fechaId)
            .maybeSingle();
          if ((f as any)?.circuito_id) {
            // Vuelta mínima válida del circuito (consulta aparte: tolerante
            // a que la migración de cronometraje no esté corrida)
            supabase
              .from("circuitos")
              .select("vuelta_min_s")
              .eq("id", (f as any).circuito_id)
              .maybeSingle()
              .then(({ data: vm, error }) => {
                if (!error && (vm as any)?.vuelta_min_s) vueltaMinSRef.current = (vm as any).vuelta_min_s;
              });
            const { data: c } = await supabase
              .from("circuitos")
              .select("trazado_coords, geocerca_pista, geocerca_recinto")
              .eq("id", (f as any).circuito_id)
              .single();
            if (c && (c.trazado_coords?.length ?? 0) >= 2) {
              setTrazado(c.trazado_coords);
              if (geocercaDefinida(c.geocerca_pista))   setGeocerca(c.geocerca_pista);
              if (geocercaDefinida(c.geocerca_recinto)) setGeocercaRecinto(c.geocerca_recinto);
              return;
            }
          }
        }
      } catch { /* columna sin migrar u otro error → fallback global */ }
      getTrazadoActivo().then((coords) => { if (coords) setTrazado(coords); });
      getGeocercaActiva('pista').then((coords) => { if (coords) setGeocerca(coords); });
      getGeocercaActiva('recinto').then((coords) => { if (coords) setGeocercaRecinto(coords); });
    };
    cargarPistaDelEvento();

    supabase
      .from("estado_pista")
      .select("*")
      .eq("activo", true)
      .single()
      .then(({ data }) => {
        if (data) setEstadoPista({ bandera: data.bandera || "verde", sector: data.sector, mensaje: data.mensaje });
      });

    // Cargar sectores (solo actualizar estado si los datos realmente cambiaron,
    // para no redibujar el mapa y la pizarra sin necesidad)
    const aplicarSectores = (data: Sector[] | null) => {
      if (!data) return;
      setSectores(prev => JSON.stringify(prev) === JSON.stringify(data) ? prev : data);
    };
    const recargarSectores = () =>
      supabase
        .from("sectores_pista")
        .select("*")
        .order("orden")
        .then(({ data }) => aplicarSectores(data as Sector[] | null));

    recargarSectores();

    // Canales SEPARADOS para bandera global y sectores — si comparten canal,
    // los eventos pueden cruzarse y la bandera global "parpadea" con los
    // cambios de sector (ej: amarilla automática encendiéndose/apagándose).
    const chEstado = supabase
      .channel("flag-estado")
      .on("postgres_changes", { event: "*", schema: "public", table: "estado_pista" }, (payload) => {
        const n = payload.new as any;
        // Solo aceptar eventos que realmente sean de la fila activa de estado_pista
        // (las filas de sectores no tienen columna `activo`)
        confirmar();   // llegó un dato: eso es contacto
        if (n && n.activo === true && typeof n.bandera === "string") {
          setEstadoPista(prev =>
            prev.bandera === n.bandera && prev.sector === n.sector && prev.mensaje === n.mensaje
              ? prev
              : { bandera: n.bandera || "verde", sector: n.sector, mensaje: n.mensaje }
          );
        }
      })
      .subscribe((estado) => reportarCanal("estado", estado === "SUBSCRIBED"));

    const chSectores = supabase
      .channel("flag-sectores")
      .on("postgres_changes", { event: "*", schema: "public", table: "sectores_pista" }, (payload) => {
        // El evento YA trae la fila que cambió: se aplica sobre la lista que el
        // teléfono tiene en memoria y no se vuelve a consultar la tabla.
        //
        // Antes cada cambio de sector hacía que los doce teléfonos pidieran la
        // tabla completa en el mismo milisegundo. Esa ráfaga, encima de un
        // pelotón entero escribiendo posiciones, es lo que hacía fallar otras
        // consultas y tumbó la prueba del 4-10-2026 con cada amarilla
        // automática. Una bandera de sector tiene que costar cero consultas.
        // En un DELETE la fila viene en `old` (y `new` llega vacío, no nulo).
        confirmar();   // llegó un dato: eso es contacto
        const borrado = payload.eventType === "DELETE";
        const fila = (borrado ? payload.old : payload.new) as Partial<Sector> | null;
        if (!fila?.id) { recargarSectores(); return; }   // payload raro: red de seguridad
        setSectores(prev => {
          const sin = prev.filter(s => s.id !== fila.id);
          const next = borrado
            ? sin
            : [...sin, payload.new as Sector].sort((a, b) => a.orden - b.orden);
          return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
        });
      })
      .subscribe((estado) => reportarCanal("sectores", estado === "SUBSCRIBED"));

    return () => {
      supabase.removeChannel(chEstado);
      supabase.removeChannel(chSectores);
    };
  }, [stage, eventoActivo?.fechaId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Diferencias con los rivales (llegan del panel, 1 Hz) ─────
  // La flecha compara el número ACTUAL contra el último EXHIBIDO, no contra el
  // valor crudo: se redondea a la décima —que es lo que el piloto ve— y solo
  // cambia cuando cambia el número en pantalla. Si el dígito no se movió, se
  // conserva la flecha anterior en vez de inventar una dirección con ruido que
  // ni siquiera se está mostrando.
  const tendRef = useRef<{ ad: number | null; at: number | null; fAd: number; fAt: number }>(
    { ad: null, at: null, fAd: 0, fAt: 0 });
  /** Alguien ya cruzó su meta final. Ver EstadoCarreraViva.alguienTermino */
  const [alguienTermino, setAlguienTermino] = useState(false);
  useEffect(() => {
    if (stage !== "app" || !eventoActivo?.fechaId || !pilotoData?.id) return;
    const pid = pilotoData.id;
    return suscribirEstado(eventoActivo.fechaId, (e) => {
      // Autos detenidos en pista, sin contarme a mí: si el detenido soy yo, ya
      // lo sé, y mi propio punto rojo ya está en pantalla
      setDetenidos((e.det ?? []).filter(d => d.pid !== pid).map(d => ({ lat: d.lat, lng: d.lng })));
      // Antes del `return` de abajo: que alguien haya terminado no depende de
      // que yo aparezca en el estado, y es justamente el aviso que necesita el
      // que sigue girando.
      setAlguienTermino(e.alguienTermino === true);
      const mio = e.pilotos[pid];
      if (!mio) { setMisGaps(null); return; }
      const r = tendRef.current;
      const fAd = tendenciaGap(mio.ad, r.ad, r.fAd);
      const fAt = tendenciaGap(mio.at, r.at, r.fAt);
      tendRef.current = { ad: mio.ad, at: mio.at, fAd, fAt };
      setMisGaps({ ...mio, tendAd: fAd, tendAt: fAt });
    });
  }, [stage, eventoActivo?.fechaId, pilotoData?.id]);

  // ── Wake Lock — evita que la pantalla se apague mientras el piloto está en pista ──
  // iOS suelta el bloqueo SOLO cada vez que la página pierde el foco: una alerta
  // del sistema (la de "Deshacer texto escrito" al agitar, una llamada, el Centro
  // de Control) basta. Antes solo se re-pedía en "visibilitychange", que una
  // alerta encima de la página no dispara: el bloqueo quedaba suelto para siempre
  // y la pantalla se atenuaba hasta bloquearse. Ahora se escucha el evento
  // "release" del propio sentinel y un watchdog revisa cada 15 s que siga vivo.
  useEffect(() => {
    if (stage !== "app") return;
    if (typeof navigator === "undefined" || !("wakeLock" in navigator)) return;

    let sentinel: any = null;
    let cancelado = false;
    let pidiendo = false;

    const pedir = async () => {
      if (cancelado || pidiendo) return;
      if (sentinel && !sentinel.released) return;          // ya hay uno vivo
      if (document.visibilityState !== "visible") return;  // iOS lo rechaza oculto
      pidiendo = true;
      try {
        const s = await (navigator as any).wakeLock.request("screen");
        if (cancelado) { s.release().catch(() => {}); return; }
        sentinel = s;
        s.addEventListener?.("release", () => { if (!cancelado) pedir(); });
      } catch { /* no disponible, o rechazado (p. ej. Modo de bajo consumo) */ }
      finally { pidiendo = false; }
    };

    pedir();
    const reintentar = () => { if (document.visibilityState === "visible") pedir(); };
    document.addEventListener("visibilitychange", reintentar);
    window.addEventListener("focus", reintentar);
    window.addEventListener("pageshow", reintentar);
    const watchdog = setInterval(reintentar, 15000);

    return () => {
      cancelado = true;
      clearInterval(watchdog);
      document.removeEventListener("visibilitychange", reintentar);
      window.removeEventListener("focus", reintentar);
      window.removeEventListener("pageshow", reintentar);
      sentinel?.release().catch(() => {});
    };
  }, [stage]);

  // ── Pila de deshacer vacía mientras el piloto está en pista ──
  // Se vacía al entrar a la app (los campos de login/registro ya están
  // desmontados) y cada vez que se cierra una edición del perfil, para que
  // agitar el teléfono en pista no encuentre nada que deshacer.
  useEffect(() => {
    if (stage !== "app") return;
    if (editCampo || showFormAuto) return;
    const t = setTimeout(vaciarPilaDeshacer, 400);
    return () => clearTimeout(t);
  }, [stage, editCampo, showFormAuto]);

  // ── Mensajes del director de carrera (Realtime) ──────────────
  useEffect(() => {
    if (stage !== "app" || !pilotoData?.id) return;

    const mostrarMensaje = (m: MensajePiloto) => {
      setMensajeActivo(m);
      // Vibrar: patrón diferente por tipo
      if (typeof navigator !== "undefined" && navigator.vibrate) {
        if (m.tipo === "danger")       navigator.vibrate([300, 100, 300, 100, 300]);
        else if (m.tipo === "warning") navigator.vibrate([200, 80, 200]);
        else                           navigator.vibrate(150);
      }
      // Auto-dismiss según tipo
      if (mensajeDismissRef.current) clearTimeout(mensajeDismissRef.current);
      const delay = m.tipo === "danger" ? 12000 : m.tipo === "warning" ? 9000 : 7000;
      mensajeDismissRef.current = setTimeout(() => setMensajeActivo(null), delay);
    };

    const ch = supabase
      .channel("piloto-mensajes")
      .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "mensajes_piloto" },
        payload => {
          const m = payload.new as any;
          // Solo mostrar si es para este piloto o broadcast (null)
          if (m.piloto_id === null || m.piloto_id === pilotoData.id) {
            mostrarMensaje(m as MensajePiloto);
          }
        })
      .subscribe();

    return () => {
      supabase.removeChannel(ch);
      if (mensajeDismissRef.current) clearTimeout(mensajeDismissRef.current);
    };
  }, [stage, pilotoData?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Refs para geocercas (acceso siempre actualizado dentro del intervalo) ──
  const geocercaGpsRef = useRef<GeocercaCoords>([]);
  const recintoGpsRef  = useRef<GeocercaCoords>([]);
  useEffect(() => { geocercaGpsRef.current = geocerca; }, [geocerca]);
  useEffect(() => { recintoGpsRef.current  = geocercaRecinto; }, [geocercaRecinto]);
  // Auto activo del piloto: el historial en vivo asigna km/min a este vehículo
  const vehiculoActivoRef = useRef<string | null>(null);
  useEffect(() => { vehiculoActivoRef.current = (pilotoData as any)?.vehiculo_activo_id ?? null; }, [pilotoData]);

  // ── Cronometraje referencial: detector de cruces de meta ──────
  // La vuelta se detecta EN el teléfono con el GPS a ~1 Hz (watchPosition),
  // independiente de la frecuencia de envío al mapa. El instante del cruce
  // se interpola entre las dos lecturas que rodean la meta.
  const trazadoRef = useRef<Coordenada[]>([]);
  // El trazado preparado (distancias acumuladas) se recalcula solo al cambiar
  // el circuito, no en cada lectura del GPS
  const trazadoPrepRef = useRef<TrazadoPreparado | null>(null);
  const fechaIdRef = useRef<string | null>(null);
  useEffect(() => { fechaIdRef.current = eventoActivo?.fechaId ?? null; }, [eventoActivo?.fechaId]);
  useEffect(() => {
    trazadoRef.current = trazado;
    trazadoPrepRef.current = prepararTrazado(trazado);
  }, [trazado]);
  const vueltaMinSRef  = useRef(40); // vuelta mínima válida (por circuito)
  const tandaPilotoRef = useRef<{
    id: string; tipo: string; inicioMs: number;
    deadlineMs: number | null; metaIdx: number;
    vueltasProg: number | null;
    largadaMs: number | null; // se retiró el pace car; antes = vuelta de formación
    finMs: number | null; // tanda finalizada: gracia para cerrar la vuelta en curso
  } | null>(null);
  const cronoRef = useRef({
    progAnt: null as number | null, // progreso 0..1 de la lectura anterior
    tAnt: 0,                        // timestamp de la lectura anterior
    armado: false,                  // histéresis: pasó por mitad de circuito
    ultimoCruceMs: 0,
    numero: 0,
    cruces: [] as number[],         // instantes de los cruces propios (para separar formación de carrera)
    cerrado: false,                 // cruzó la meta tras el fin de la carrera/tanda
    liderTermino: false,            // alguien ya completó las vueltas programadas
    posAnt: null as { lat: number; lng: number } | null, // lectura anterior del GPS
    avance: 0,                      // metros recorridos desde el último cruce válido
  });

  // Vigilar la tanda activa del evento (poll cada 10 s; tolerante a
  // migración pendiente de la tabla tandas)
  useEffect(() => {
    if (stage !== "app" || !eventoActivo?.fechaId || !pilotoData?.id) {
      tandaPilotoRef.current = null;
      return;
    }
    const fid = eventoActivo.fechaId;
    const pid = pilotoData.id;

    const aplicar = (t: any | null) => {
      if (!t) { tandaPilotoRef.current = null; setEnFormacion(false); return; }
      // Tanda finalizada: ventana de gracia de 5 min para que el piloto
      // cierre la vuelta que ya venía corriendo (ese cruce SÍ vale)
      const finMs = t.fin ? new Date(t.fin).getTime() : null;
      if (finMs && Date.now() > finMs + 5 * 60000) { tandaPilotoRef.current = null; return; }
      // Carrera ya iniciada pero sin largada marcada: vuelta de formación
      setEnFormacion(t.tipo === "carrera" && !t.largada_at && !finMs);
      if (tandaPilotoRef.current?.id !== t.id) {
        // Tanda nueva: reiniciar el detector y retomar la cuenta si la app
        // se recargó a mitad de tanda
        cronoRef.current = { progAnt: null, tAnt: 0, armado: false, ultimoCruceMs: 0, numero: 0, cruces: [], cerrado: false, liderTermino: false, posAnt: null, avance: 0 };
        // Se reponen TODOS los cruces, no solo el último.
        //
        // `cruces` es el arreglo del que sale el número de vueltas que este
        // teléfono le transmite al panel. Antes acá se reponían `numero` y
        // `ultimoCruceMs` pero el arreglo quedaba vacío para siempre, así que
        // el teléfono informaba CERO vueltas mientras el resto iba en la 7. Y
        // cero vueltas significa, para el panel, que toda la pista lo está
        // doblando: bandera azul permanente sobre un auto que va puntero.
        //
        // Se dispara con cualquier reinicio del detector — un corte de señal,
        // una recarga de la app, el efecto volviendo a montarse— así que no es
        // un caso raro.
        supabase
          .from("vueltas")
          .select("numero, cruce_at")
          .eq("tanda_id", t.id)
          .eq("piloto_id", pid)
          .order("numero", { ascending: true })
          .then(({ data, error }) => {
            // Si la consulta falla no se repone nada y el detector arranca de
            // cero, que es lo que había antes: no empeora, pero tampoco se
            // toma el fallo por "este piloto no tiene vueltas".
            if (error || !data?.length) return;
            if (tandaPilotoRef.current?.id !== t.id) return;
            const filas = data as { numero: number; cruce_at: string }[];
            cronoRef.current.cruces        = filas.map(f => new Date(f.cruce_at).getTime());
            cronoRef.current.numero        = filas[filas.length - 1].numero;
            cronoRef.current.ultimoCruceMs = new Date(filas[filas.length - 1].cruce_at).getTime();
          });
      }
      const inicioMs = new Date(t.inicio).getTime();
      tandaPilotoRef.current = {
        id: t.id,
        tipo: t.tipo,
        inicioMs,
        deadlineMs: deadlineTanda(t),
        metaIdx: t.meta_idx ?? 0,
        vueltasProg: t.vueltas_programadas ?? null,
        largadaMs: t.largada_at ? new Date(t.largada_at).getTime() : null,
        finMs,
      };
      // Carrera a N vueltas: vigilar si el líder ya completó las programadas
      if (t.tipo === "carrera" && t.vueltas_programadas && !cronoRef.current.liderTermino) {
        const desde = desdeLargadaMs(t.largada_at ? new Date(t.largada_at).getTime() : null);
        if (desde == null) {
          // Sin largada marcada: el máximo número de cruce, como siempre
          supabase
            .from("vueltas")
            .select("numero")
            .eq("tanda_id", t.id)
            .order("numero", { ascending: false })
            .limit(1)
            .then(({ data }) => {
              const maxCruces = (data?.[0] as any)?.numero || 0;
              if (maxCruces - 1 >= t.vueltas_programadas) cronoRef.current.liderTermino = true;
            });
        } else {
          // Con largada marcada hay que contar por piloto: el número de cruce
          // incluye las pasadas detrás del pace car, que no son de carrera
          supabase
            .from("vueltas")
            .select("piloto_id")
            .eq("tanda_id", t.id)
            .gt("cruce_at", new Date(desde).toISOString())
            .then(({ data }) => {
              const cuenta = new Map<string, number>();
              for (const v of (data ?? []) as { piloto_id: string }[]) {
                cuenta.set(v.piloto_id, (cuenta.get(v.piloto_id) ?? 0) + 1);
              }
              const lider = cuenta.size ? Math.max(...cuenta.values()) : 0;
              if (lider >= t.vueltas_programadas) cronoRef.current.liderTermino = true;
            });
        }
      }
    };

    const cargar = async () => {
      try {
        // Sin filtrar por fin: la última tanda aunque esté finalizada,
        // para respetar la ventana de gracia de la vuelta en curso
        const { data, error } = await supabase
          .from("tandas")
          .select("*")
          .eq("fecha_id", fid)
          .order("inicio", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (!error) aplicar(data ?? null);
      } catch { /* tandas sin migrar */ }
    };
    cargar();
    const poll = setInterval(cargar, 10_000);
    return () => { clearInterval(poll); tandaPilotoRef.current = null; };
  }, [stage, eventoActivo?.fechaId, pilotoData?.id]);

  // ── Envío GPS a Supabase (background) ────────────────────────
  // Manda posición a ubicaciones_piloto cada 3s cuando hay sesión activa.
  // Se activa automáticamente al crear la sesión (suscripción Realtime).
  useEffect(() => {
    if (stage !== "app" || !pilotoData?.id || gpsPermiso !== "granted") return;

    const pilotoId = pilotoData.id;
    let sesionId: string | null = null;
    let watchId: number | null = null;
    let intervalo: ReturnType<typeof setInterval> | null = null;
    let ultimaPos: GeolocationPosition | null = null;

    // ── Posiciones en vivo por broadcast (1 Hz) ───────────────
    // Alimenta el cálculo de diferencias contra el auto de adelante y de atrás.
    // Es efímero y no escribe en la base: la escritura cada 3 s sigue aparte
    // como registro y como respaldo si el canal no llega a abrir.
    let emisor: ReturnType<typeof abrirEmisorPosiciones> | null = null;
    let fechaEmisor: string | null = null;

    const asegurarEmisor = () => {
      const fid = fechaIdRef.current;
      if (fid === fechaEmisor) return emisor;
      emisor?.cerrar();
      emisor = fid ? abrirEmisorPosiciones(fid) : null;
      fechaEmisor = fid;
      return emisor;
    };

    // ── Traza GPS cruda (diagnóstico de cronometraje) ──────────
    const traza: FilaTrazaGps[] = [];
    let trazaIntervalo: ReturnType<typeof setInterval> | null = null;
    let trazaApagada = false; // migración sin correr → no insistir

    const volcarTraza = async () => {
      if (trazaApagada || traza.length === 0) return;
      const lote = traza.splice(0, traza.length);
      const { error } = await registrarTrazaGps(lote);
      if (!error) return;
      if (/relation|does not exist|schema cache|traza_gps/i.test(error)) {
        trazaApagada = true; // tabla sin migrar: la app sigue igual, sin traza
        return;
      }
      // Error de red: devolver el lote al buffer para el próximo intento,
      // recortando lo más viejo si se acumuló demasiado sin señal
      traza.unshift(...lote);
      if (traza.length > 600) traza.splice(0, traza.length - 600);
    };

    // ── Odómetro en vivo: acumula km, minutos y velocidad máxima de la
    //    sesión y los guarda en historial_pista cada ~30 s. No depende de
    //    que el admin cierre la sesión.
    const hist = { minBase: 0, lastLat: null as number | null, lastLng: null as number | null, km: 0, velMax: 0, ticks: 0 };

    const upsertHistorial = () => {
      if (!sesionId) return;
      const minutos = hist.minBase + Math.round((hist.ticks * 3) / 60);
      supabase.from("historial_pista").upsert({
        piloto_id:   pilotoId,
        sesion_id:   sesionId,
        vehiculo_id: vehiculoActivoRef.current,
        minutos,
        km:          Math.round(hist.km * 100) / 100,
        vel_max:     hist.velMax,
      }, { onConflict: "sesion_id" }).then(() => { /* fire and forget */ });
    };

    // El motivo no es opcional a propósito: de las dos caídas analizadas, lo
    // único que faltaba para diagnosticar en vez de suponer era POR QUÉ se
    // apagó este teléfono. Ver docs/INCIDENTE_2026-10-18.md
    const detenerGPS = (motivo: string) => {
      if (sesionId) registrarEventoCliente("gps_detenido", motivo, undefined, sesionId);
      // Último volcado del odómetro y de la traza antes de apagar
      upsertHistorial();
      volcarTraza();
      if (watchId !== null)  { navigator.geolocation.clearWatch(watchId); watchId = null; }
      if (intervalo)         { clearInterval(intervalo); intervalo = null; }
      if (trazaIntervalo)    { clearInterval(trazaIntervalo); trazaIntervalo = null; }
      emisor?.cerrar(); emisor = null; fechaEmisor = null;
      sesionId = null;
    };

    const iniciarGPS = (sid: string) => {
      if (sesionId === sid) return; // ya corriendo con esta sesión
      // Esto también vuelca la traza, así que produce la MISMA huella que un
      // apagón. Sin el motivo, los dos casos se confundían en el análisis.
      detenerGPS("cambio de sesión: llegó otra distinta");
      registrarEventoCliente("gps_iniciado", "sesión activa", undefined, sid);
      sesionId = sid;
      // Reset del odómetro + retomar lo ya acumulado de esta sesión
      // (por si la app se recargó a mitad de tanda)
      hist.minBase = 0; hist.lastLat = null; hist.lastLng = null;
      hist.km = 0; hist.velMax = 0; hist.ticks = 0;
      supabase.from("historial_pista")
        .select("minutos, km, vel_max")
        .eq("sesion_id", sid)
        .maybeSingle()
        .then(({ data: prev }) => {
          if (prev && sesionId === sid) {
            hist.minBase = prev.minutos || 0;
            hist.km      = Number(prev.km) || 0;
            hist.velMax  = prev.vel_max || 0;
          }
        });
      if (!navigator.geolocation) return;

      // Posición sobre el trazado: punto más cercano y progreso 0..1 de la
      // vuelta con la meta como origen. Se calcula UNA vez por lectura y la
      // usan tanto el detector como la traza cruda, para que lo que se graba
      // sea exactamente lo que el detector vio.
      const posicionEnTrazado = (lat: number, lng: number) => {
        const tzp = trazadoPrepRef.current;
        if (!tzp) return { idx: null as number | null, prog: null as number | null, dist: null as number | null };
        // Proyección sobre el SEGMENTO, no salto al punto más cercano: da una
        // distancia continua. Medido contra MyLaps sobre la Carrera 2, esto
        // bajó el error de los tiempos de vuelta de 0,240 s a 0,014 s.
        const p = proyectar(lat, lng, tzp);
        const metaDist = distanciaDeMeta(tandaPilotoRef.current?.metaIdx ?? 0, tzp);
        return {
          idx:  p.idx,
          prog: progresoDesdeMeta(p.distancia, metaDist, tzp.largo),
          dist: p.desvio,          // distancia perpendicular al eje: corredor de meta
          recorrido: p.distancia,  // metros sobre el trazado, para los gaps
        };
      };

      // Detector de cruce de meta (corre a ~1 Hz con cada lectura del GPS)
      const detectarCruceMeta = (pos: GeolocationPosition, p: { idx: number | null; prog: number | null; dist: number | null; recorrido?: number | null }) => {
        const tanda = tandaPilotoRef.current;
        const tr    = trazadoRef.current;
        const c     = cronoRef.current;
        if (!tanda || c.cerrado || tr.length < 8 || !sesionId) return;
        if (p.prog === null) return;

        // El detector NO usa la geocerca. Antes sí, y cualquier pellizco del
        // polígono cerca de meta borraba cruces: en la carrera del 9 ago la
        // geocerca se angostaba en la recta y le costó 3 vueltas a un piloto,
        // aunque iba a 9-28 m del eje de pista. Contar vueltas no debe depender
        // de con cuánto cuidado se dibujó un polígono, así que lo que se exige
        // es ir CERCA DEL TRAZADO. La geocerca sigue mandando en "en pista /
        // boxes", que es para lo que sirve.
        if (p.dist !== null && p.dist > CORREDOR_META_M) return; // sin borrar progAnt

        const prog  = p.prog;
        const ahora = msValido(pos.timestamp);

        // ── Cuántos metros se recorrieron de verdad ────────────────
        // Distancia entre lecturas consecutivas del GPS, cruda, no proyectada
        // sobre el trazado. Lo intenté primero con el avance proyectado y sale
        // PEOR: en un circuito trabado la proyección salta entre dos tramos
        // vecinos y ese salto se resta del avance. Medido sobre la jornada del
        // 19-12-2026 daba 8 y 6 vueltas donde la cruda da 13 y 13.
        //
        // El piso de PASO_MIN_M es lo que impide que un auto detenido sume
        // solos: el GPS tiembla uno o dos metros por lectura y, sin piso, un
        // auto parado acumularía una vuelta entera en unos minutos. A 1 Hz,
        // cualquier auto que se mueva sobre 11 km/h supera el piso en cada
        // lectura, así que no se pierde movimiento real.
        const largoTz = trazadoPrepRef.current?.largo ?? null;
        if (c.posAnt) {
          const paso = distanciaRecorridaKm([c.posAnt, { lat: pos.coords.latitude, lng: pos.coords.longitude }]) * 1000;
          if (paso >= PASO_MIN_M) c.avance += paso;
        }
        c.posAnt = { lat: pos.coords.latitude, lng: pos.coords.longitude };

        // Histéresis: el detector se arma al pasar por la mitad del circuito
        if (prog > 0.4 && prog < 0.7) c.armado = true;

        // Cruce = el progreso retrocedió más de media vuelta. Antes se exigía
        // ver una lectura después del 88% Y otra antes del 12%; si el GPS se
        // salteaba justo esa ventana, la vuelta se perdía entera. Preguntar por
        // el retroceso aguanta lecturas perdidas.
        const pAnt  = c.progAnt;
        const cruzo = c.armado && pAnt !== null && prog < pAnt - 0.5;
        if (cruzo && pAnt !== null) {
          // Interpolar el instante exacto del cruce entre ambas lecturas
          const tramoAntes   = 1 - pAnt;
          const frac         = (tramoAntes / (tramoAntes + prog)) || 0.5;
          const cruceMs      = c.tAnt + (ahora - c.tAnt) * frac;
          // ── Vuelta válida: por METROS RECORRIDOS, no por tiempo ────
          // La regla vieja era un mínimo de segundos configurado a mano por
          // circuito (`vuelta_min_s`, 40 s por defecto). Un número fijo no
          // puede servir en un kartódromo de 417 m y en Codegua de 2.550 a la
          // vez, y cuando queda mal no avisa: descarta vueltas buenas y además
          // le suma su tiempo a la siguiente. Ver FRACCION_VUELTA_MIN.
          //
          // Sin trazado preparado no hay metros que medir, así que ahí se
          // conserva la regla por tiempo como respaldo.
          const minMetros = largoTz ? largoTz * FRACCION_VUELTA_MIN : null;
          const suficiente = minMetros != null
            ? c.avance >= minMetros
            : cruceMs - c.ultimoCruceMs >= vueltaMinSRef.current * 1000;

          if (!c.ultimoCruceMs || suficiente) {
            const tiempo = c.ultimoCruceMs ? Math.round(cruceMs - c.ultimoCruceMs) : null;
            c.numero += 1;
            // Se guarda en hora de SERVIDOR: se compara contra la largada, que
            // viene del servidor. El tiempo de vuelta sigue saliendo de la resta
            // de horas del propio teléfono, donde el desfase se cancela solo.
            c.cruces.push(aHoraServidor(cruceMs));
            c.armado = false;
            c.ultimoCruceMs = cruceMs;
            c.avance = 0;   // empieza a contar la vuelta siguiente
            // offset_ms se GUARDA pero no se aplica: cruce_at sigue siendo la
            // hora del teléfono, igual que siempre. Con el desfase al lado, los
            // gaps entre pilotos se pueden corregir después en el análisis sin
            // cambiar lo que la app muestra en vivo.
            supabase.from("vueltas").insert({
              tanda_id:  tanda.id,
              piloto_id: pilotoId,
              numero:    c.numero,
              cruce_at:  new Date(cruceMs).toISOString(),
              tiempo_ms: tiempo,
              offset_ms: getOffsetReloj(),
            }).then(({ error }) => {
              // Columna sin migrar: reintentar sin ella para no perder la vuelta
              if (error && /offset_ms/i.test(error.message)) {
                supabase.from("vueltas").insert({
                  tanda_id:  tanda.id,
                  piloto_id: pilotoId,
                  numero:    c.numero,
                  cruce_at:  new Date(cruceMs).toISOString(),
                  tiempo_ms: tiempo,
                }).then(() => { /* fire and forget */ });
              }
            });

            // La carrera/tanda termina por TIEMPO o por VUELTAS, lo que
            // ocurra primero. Este cruce cierra la participación del piloto
            // (la vuelta iniciada antes del final SÍ vale):
            // 1) tiempo de tanda cumplido
            const cruceServidor = aHoraServidor(cruceMs);
            if (tanda.deadlineMs && cruceServidor > tanda.deadlineMs) c.cerrado = true;
            // 2) carrera a N vueltas: el propio piloto las completó…
            //    Con la largada marcada se cuentan solo las vueltas POSTERIORES
            //    a ella: las pasadas detrás del pace car no son de carrera. Sin
            //    marcar, se descuenta la de salida como siempre.
            const completadas = vueltasDeCarrera(c.cruces, tanda.largadaMs);
            if (tanda.tipo === "carrera" && tanda.vueltasProg && completadas >= tanda.vueltasProg) c.cerrado = true;
            // 3) …o el líder ya las completó (bandera de cuadros)
            if (tanda.tipo === "carrera" && c.liderTermino) c.cerrado = true;
            // 4) tanda ya finalizada (auto o manual): este cruce fue la
            //    vuelta de gracia — cerrar
            if (tanda.finMs && cruceServidor > tanda.finMs) c.cerrado = true;
          }
        }
        c.progAnt = prog;
        c.tAnt    = ahora;
      };

      // ── Traza cruda: una fila por lectura del GPS ──────────────
      // Se acumula en memoria y se vuelca en lotes. Solo se graba lo que sirve
      // para analizar (en tanda, o dentro de la pista): una jornada entera en
      // boxes llenaría la tabla sin aportar nada.
      const bufferTraza = (pos: GeolocationPosition, p: { idx: number | null; prog: number | null; dist?: number | null; recorrido?: number | null }) => {
        const sid = sesionId;
        if (trazaApagada || !sid) return;
        const tanda = tandaPilotoRef.current;
        const gc    = geocercaGpsRef.current;
        const lat   = pos.coords.latitude, lng = pos.coords.longitude;
        const dentro = geocercaDefinida(gc) ? puntoEnGeocerca({ lat, lng }, gc) : null;
        if (!tanda && dentro !== true) return;

        // Tope de memoria (~10 min sin red): se descarta lo más viejo, que es
        // lo que menos sirve para entender qué está pasando ahora.
        if (traza.length >= 600) traza.shift();

        traza.push({
          piloto_id:       pilotoId,
          sesion_id:       sid,
          tanda_id:        tanda?.id ?? null,
          t_dispositivo:   new Date(msValido(pos.timestamp)).toISOString(),
          offset_ms:       getOffsetReloj(),
          lat,
          lng,
          precision_m:     pos.coords.accuracy ?? null,
          velocidad_ms:    pos.coords.speed ?? null,
          rumbo:           pos.coords.heading ?? null,
          idx_trazado:     p.idx,
          progreso:        p.prog,
          armado:          cronoRef.current.armado,
          dentro_geocerca: dentro,
        });
      };

      let ultimaEmisionMs = 0;
      const emitirPosicion = (
        pos: GeolocationPosition,
        p: { prog: number | null; recorrido?: number | null },
      ) => {
        const em = asegurarEmisor();
        if (!em) return;
        // Dormido: el auto no se mueve, así que repetir la misma posición cada
        // segundo solo gasta radio
        if (dormidaRef.current && Date.now() - ultimaEmisionMs < EMISION_DORMIDO_MS) return;
        ultimaEmisionMs = Date.now();
        const gc = geocercaGpsRef.current;
        const lat = pos.coords.latitude, lng = pos.coords.longitude;
        const tanda = tandaPilotoRef.current;
        em.enviar({
          pid:   pilotoId,
          // Hora de servidor: los relojes de los teléfonos no coinciden y sin
          // alinearlos las diferencias entre pilotos salen corridas
          t:     aHoraServidor(msValido(pos.timestamp)),
          lat, lng,
          d:     p.recorrido ?? null,
          p:     p.prog,
          v:     pos.coords.speed ?? null,
          vu:    vueltasComparables(cronoRef.current.cruces, tanda),
          pista: geocercaDefinida(gc) ? puntoEnGeocerca({ lat, lng }, gc) : null,
          bd:    banderaVistaRef.current,
          bat:   bateriaRef.current,
          foco:  focoRef.current,
        });
      };

      watchId = navigator.geolocation.watchPosition(
        pos => {
          ultimaPos = pos;
          const p = posicionEnTrazado(pos.coords.latitude, pos.coords.longitude);
          detectarCruceMeta(pos, p);
          bufferTraza(pos, p);
          emitirPosicion(pos, p);

          // Reposo de pantalla. El GPS nunca baja su ritmo: es lo que detecta
          // que el auto arrancó, y de él depende despertar a tiempo.
          const kmh = pos.coords.speed != null ? pos.coords.speed * 3.6 : 0;
          if (kmh > DESPERTAR_KMH) {
            ultimoMovRef.current = Date.now();
            if (dormidaRef.current) { dormidaRef.current = false; setPantallaDormida(false); }
          } else if (
            conduccionRef.current && !dormidaRef.current &&
            Date.now() - ultimoMovRef.current > REPOSO_MS
          ) {
            dormidaRef.current = true;
            setPantallaDormida(true);
          }
        },
        null,
        { enableHighAccuracy: true, maximumAge: 1000 }
      );

      trazaIntervalo = setInterval(volcarTraza, 10_000);

      intervalo = setInterval(async () => {
        if (!ultimaPos || !sesionId) return;
        const lat = ultimaPos.coords.latitude;
        const lng = ultimaPos.coords.longitude;
        const gc = geocercaGpsRef.current;
        const rc = recintoGpsRef.current;
        const dentro = geocercaDefinida(gc)
          ? puntoEnGeocerca({ lat, lng }, gc)
          : true;
        // Estado del recinto: lo que ve el piloto es lo que ve el admin
        const dentroRecinto = geocercaDefinida(rc)
          ? puntoEnGeocerca({ lat, lng }, rc)
          : null;

        // Task #58: posición para detectar el sector del piloto
        // (funciona también en landscape, donde SpeedCard no está montado)
        setPosPiloto({ lat, lng, dentro: geocercaDefinida(gc) ? dentro : null, t: Date.now() });

        // ── Odómetro en vivo ──
        const velTick = ultimaPos.coords.speed != null ? Math.round(ultimaPos.coords.speed * 3.6) : 0;
        hist.ticks++;
        if (velTick > hist.velMax) hist.velMax = velTick;
        if (hist.lastLat !== null && hist.lastLng !== null) {
          // distanciaRecorridaKm ya filtra saltos de GPS > 300 m
          hist.km += distanciaRecorridaKm([{ lat: hist.lastLat, lng: hist.lastLng }, { lat, lng }]);
        }
        hist.lastLat = lat; hist.lastLng = lng;
        if (hist.ticks % 10 === 0) upsertHistorial(); // cada ~30 s

        await registrarUbicacion({
          piloto_id:        pilotoId,
          sesion_id:        sesionId!,
          lat,
          lng,
          velocidad:        ultimaPos.coords.speed != null
                              ? Math.round(ultimaPos.coords.speed * 3.6)
                              : 0,
          precision_metros: Math.round(ultimaPos.coords.accuracy),
          dentro_geocerca:  dentro,
          dentro_recinto:   dentroRecinto,
        });
      }, 3000);
    };

    // ── Función central: consultar sesión activa ──────────────
    // Una consulta que FALLA no es una sesión cerrada.
    //
    // Antes acá se leía solo `data`. Si la consulta se caía —la base ocupada,
    // un tropiezo de red, dos filas donde maybeSingle espera una— llegaba
    // `null`, exactamente igual que cuando no hay sesión, y el teléfono lo
    // tomaba como "me cerraron la sesión" y apagaba el GPS.
    //
    // El 4-10-2026 eso tumbó la prueba dos veces. Al encenderse una amarilla
    // automática los doce teléfonos consultaban la base en el mismo
    // milisegundo; la consulta de sesión que venía en camino fallaba para
    // todos a la vez y los doce autos se quedaban sin GPS en el mismo segundo.
    // Quedó registrado en traza_gps: 46 filas de 11 sesiones volcadas en un
    // segundo —la huella de detenerGPS()— y después silencio.
    //
    // Ahora el error se mira. Si la base no respondió, no se toca nada: el GPS
    // sigue corriendo y se vuelve a preguntar en el siguiente turno.
    let sinSesionSeguidas = 0;
    const checkSession = async () => {
      const { data, error } = await supabase
        .from("sesiones")
        .select("id, estado, bandera_piloto")
        .eq("piloto_id", pilotoId)
        .eq("estado", "activa")
        .maybeSingle();

      // La base no respondió. No sabemos nada nuevo, así que no cambiamos nada.
      if (error) {
        // Esta es la consulta que el 4 de octubre, al fallar, apagaba el GPS.
        // Ahora no lo apaga — pero que falle sigue siendo la señal temprana de
        // que la base está sufriendo, y eso hay que poder verlo después.
        registrarEventoCliente("consulta_fallida", "sesión activa", { mensaje: error.message }, sesionId);
        return;
      }

      if (data?.id) {
        sinSesionSeguidas = 0;
        iniciarGPS(data.id);
        // Task #58: bandera personal asignada por el director
        setBanderaPersonal(data.bandera_piloto ?? null);
        return;
      }

      // Respuesta buena y sin sesión activa. Aun así se exigen varias seguidas
      // antes de apagar: dejar a un piloto sin cronometraje a mitad de tanda es
      // mucho peor que seguir midiendo unos segundos de más.
      sinSesionSeguidas++;
      if (sinSesionSeguidas < CONFIRMACIONES_CIERRE) return;
      if (sesionId) detenerGPS(`consulta: ${CONFIRMACIONES_CIERRE} respuestas seguidas sin sesión activa`);
      setBanderaPersonal(null);
    };

    // ── Desfase de reloj contra el servidor ───────────────────
    // Se mide al entrar y cada 5 min. Queda guardado junto a cada vuelta y a
    // cada punto de la traza para poder alinear después los tiempos de pilotos
    // distintos. No cambia nada de lo que la app muestra en vivo.
    medirOffsetReloj();
    const relojInterval = setInterval(() => { medirOffsetReloj(); }, 300_000);

    // 1. Verificar sesión activa al montar (inmediato)
    checkSession();

    // 2. Consulta de respaldo cada 8–12 s — garantiza el arranque aunque
    //    Realtime falle o `sesiones` no esté en la publicación.
    //    El azar del intervalo es a propósito: con setInterval fijo los
    //    teléfonos terminaban preguntando todos en el mismo instante y una
    //    sola mala racha de la base los afectaba a todos juntos. Desfasados,
    //    las consultas se reparten en el tiempo.
    //    `pollCancelado` evita que una consulta en vuelo al desmontar vuelva a
    //    agendarse y deje un temporizador huérfano preguntando para siempre.
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let pollCancelado = false;
    const programarPoll = () => {
      if (pollCancelado) return;
      pollTimer = setTimeout(() => {
        checkSession().finally(programarPoll);
      }, POLL_SESION_MS + Math.random() * POLL_SESION_AZAR_MS);
    };
    programarPoll();

    // 3. Suscripción Realtime (arranque instantáneo cuando sesiones
    //    está habilitado en supabase_realtime).
    const ch = supabase
      .channel("piloto-sesion-watch")
      .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "sesiones" },
        payload => {
          const s = payload.new as any;
          if (s.piloto_id === pilotoId && s.estado === "activa") {
            iniciarGPS(s.id);
          }
        })
      .on("postgres_changes",
        { event: "UPDATE", schema: "public", table: "sesiones" },
        payload => {
          const s = payload.new as any;
          if (s.piloto_id === pilotoId) {
            if (s.estado === "activa") {
              iniciarGPS(s.id);
              // Task #58: bandera personal en tiempo real
              setBanderaPersonal(s.bandera_piloto ?? null);
            }
            if (s.estado === "inactiva") {
              // Este camino apaga con UN solo evento, sin confirmar nada. Es el
              // principal sospechoso de las caídas de Interlomas y hasta ahora
              // no dejaba rastro ninguno.
              detenerGPS("evento en vivo: la sesión pasó a inactiva");
              setBanderaPersonal(null);
            }
          }
        })
      .subscribe();

    return () => {
      pollCancelado = true;
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = null;
      clearInterval(relojInterval);
      detenerGPS("la pantalla del piloto se desmontó");
      vaciarDiagnostico();
      supabase.removeChannel(ch);
    };
  }, [stage, pilotoData?.id, gpsConcedido]); // eslint-disable-line react-hooks/exhaustive-deps


  // Nota: acá vivía la detección de orientación. Se eliminó a propósito.
  // El acelerómetro no distingue la gravedad de la fuerza lateral, así que en
  // curva el teléfono "creía" que lo habían girado y el pizarrón se caía. Ahora
  // el modo conducción se entra por botón y se dibuja apaisado dentro de la
  // pantalla vertical, sin consultar la orientación en ningún momento.

  // El modo fijo sobrevive a una recarga (iOS puede reiniciar la app sola a
  // mitad de tanda) pero no a cerrar la pestaña
  useEffect(() => {
    if (typeof sessionStorage === "undefined") return;
    if (sessionStorage.getItem("modo_conduccion") === "1") setModoFijo(true);
  }, []);
  useEffect(() => {
    if (typeof sessionStorage === "undefined") return;
    if (modoFijo) sessionStorage.setItem("modo_conduccion", "1");
    else sessionStorage.removeItem("modo_conduccion");
  }, [modoFijo]);

  // Salir del evento suelta el modo fijo: nadie debe quedar atrapado en el
  // pizarrón si la pulsación larga no le funciona
  useEffect(() => { if (stage !== "app") setModoFijo(false); }, [stage]);

  // El pizarrón se abre SOLO con el botón. Girar el teléfono ya no lo abre ni
  // lo cierra: el acelerómetro no distingue la gravedad de la fuerza lateral,
  // así que en curva creía que el teléfono se había girado.
  const enConduccion = modoFijo;
  // El reposo solo aplica al modo conducción. Al salir se despierta siempre:
  // si el piloto está mirando la vista vertical, no tiene sentido taparla.
  useEffect(() => {
    conduccionRef.current = enConduccion;
    if (!enConduccion) { dormidaRef.current = false; setPantallaDormida(false); }
  }, [enConduccion]);

  // ── Handlers existentes (sin cambios) ──
  const agregarAuto = () => setAutos([...autos, { id: Date.now(), marca: "", modelo: "" }]);
  const eliminarAuto = (id: number) => setAutos(autos.filter(a => a.id !== id));
  const updateAuto = (id: number, campo: "marca" | "modelo", valor: string) =>
    setAutos(autos.map(a => a.id === id ? { ...a, [campo]: valor } : a));

  const selRespuesta = (qi: number, oi: number) => {
    if (evaluado) return;
    const r = [...respuestas]; r[qi] = oi; setRespuestas(r); setEstadoPiloto("pendiente");
  };
  const evaluar = async () => {
    setEvaluado(true);
    const ok = PREGUNTAS.every((p, i) => respuestas[i] === p.correcta);
    setAprobado(ok);
    if (ok) {
      setEstadoPiloto("habilitado");
      const piloto = await getPiloto();
      if (piloto) {
        await aprobarPrueba(piloto.id);
        setPilotoData({ ...piloto, prueba_aprobada: true });
        // Registrar el campeonato aprobado (prueba por campeonato)
        if (pendingEvento?.fecha.campeonato_id) {
          await registrarPruebaCampeonato(piloto.id, pendingEvento.fecha.campeonato_id);
        }
      }
      setTimeout(() => { cargarCampeonatos(); if (piloto) cargarMisInscripciones(piloto.id); continuarTrasPrueba(); }, 1800);
    }
  };
  const reintentar = () => {
    setRespuestas(new Array(PREGUNTAS.length).fill(null));
    setEvaluado(false); setAprobado(false); setEstadoPiloto("pendiente");
  };
  const toggleCheck = (i: number) => { const c = [...checks]; c[i] = !c[i]; setChecks(c); };

  // ── Render compartido: Perfil (se usa en stage app y en eventos) ──
  const renderPerfil = () => {
              const autos: Array<{ id: string; marca: string; modelo: string }> = (pilotoData as any)?.vehiculos || [];
              const autoActivoId: string | null = (pilotoData as any)?.vehiculo_activo_id ?? null;
              const st = statsPerfil;
              const xp = st ? Math.round(st.eventos * 100 + st.minutos + st.km) : 0;
              const nivel = Math.max(1, Math.floor(xp / 500));
              const paraSiguiente = (nivel + 1) * 500 - xp;
              const pctNivel = Math.min(100, Math.round(((xp - nivel * 500 + 500) / 500) * 100));
              const nombreAuto = (id: string | null) => {
                if (id === null) return "Sin auto asignado";
                const a = autos.find(v => v.id === id);
                return a ? `${a.marca} ${a.modelo}` : "Auto eliminado";
              };
              return (
              <div className="px-4 py-4 space-y-4 bg-gray-100 min-h-full">

                {/* Cabecera: identidad + RUT fijo */}
                <div className="flex items-center gap-4 py-1">
                  <div className="w-14 h-14 rounded-2xl bg-indigo-600 text-white flex items-center justify-center text-xl font-bold">{iniciales}</div>
                  <div className="flex-1 min-w-0">
                    <p className="text-gray-900 font-bold text-lg leading-none">{nombreMostrar}</p>
                    <p className="text-gray-400 text-xs mt-1">🔒 RUT {pilotoData?.rut || "—"} · fijo e intransferible</p>
                  </div>
                  <span className={`text-xs px-2.5 py-1 rounded-full font-semibold flex-shrink-0 ${
                    habilitado ? "bg-green-100 text-green-700"
                    : estadoPiloto === "pendiente" ? "bg-amber-100 text-amber-700"
                    : "bg-red-100 text-red-600"
                  }`}>
                    {habilitado ? "Habilitado" : estadoPiloto === "pendiente" ? "Prueba pendiente" : "No habilitado"}
                  </span>
                </div>

                {msgPerfil && (
                  <div className="bg-indigo-50 border border-indigo-200 text-indigo-700 text-xs rounded-xl px-4 py-2.5">{msgPerfil}</div>
                )}

                {/* Datos de contacto (editables) */}
                <div>
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">Datos de contacto</p>
                  <div className="bg-white border border-gray-200 rounded-2xl divide-y divide-gray-100">
                    {([["correo", "Correo · una cuenta por correo", authEmail], ["telefono", "Teléfono", pilotoData?.telefono]] as const).map(([campo, label, valor]) => (
                      <div key={campo} className="flex items-center gap-3 px-4 py-3">
                        <div className="flex-1 min-w-0">
                          <p className="text-xs text-gray-400">{label}</p>
                          {editCampo === campo ? (
                            <input
                              autoFocus
                              type={campo === "correo" ? "email" : "tel"}
                              value={valorCampo}
                              onChange={e => setValorCampo(e.target.value)}
                              className="mt-1 w-full border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                            />
                          ) : (
                            <p className="text-sm text-gray-900 font-medium truncate">{valor || "—"}</p>
                          )}
                        </div>
                        <button
                          onClick={() => {
                            if (editCampo === campo) { guardarCampoPerfil(); }
                            else { setEditCampo(campo); setValorCampo(String(valor || "")); }
                          }}
                          className={`text-xs font-semibold px-3 py-1.5 rounded-lg border transition flex-shrink-0 ${
                            editCampo === campo
                              ? "bg-indigo-600 border-indigo-600 text-white"
                              : "border-gray-200 text-gray-500 hover:border-gray-300"
                          }`}
                        >
                          {editCampo === campo ? "Guardar" : "✏️"}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Mis autos */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Mis autos</p>
                    <button onClick={() => setShowFormAuto(v => !v)}
                      className="text-xs font-semibold text-indigo-600 border border-indigo-200 px-2.5 py-1 rounded-lg hover:bg-indigo-50 transition">
                      + Agregar auto
                    </button>
                  </div>
                  <div className="space-y-2">
                    {autos.map(a => {
                      const activo = a.id === autoActivoId;
                      return (
                        <button key={a.id} onClick={() => toggleAutoActivo(a.id)}
                          className={`w-full flex items-center gap-3 px-4 py-3 rounded-2xl border text-left transition ${
                            activo ? "bg-indigo-50 border-indigo-300" : "bg-white border-gray-200 hover:border-gray-300"
                          }`}>
                          <span className="text-lg flex-shrink-0">🚗</span>
                          <span className={`flex-1 text-sm font-semibold ${activo ? "text-indigo-700" : "text-gray-900"}`}>
                            {a.marca} {a.modelo}
                          </span>
                          <span className={`text-xs flex-shrink-0 ${activo ? "text-indigo-600 font-semibold" : "text-gray-400"}`}>
                            {activo ? "✓ Auto activo" : "Tocar para activar"}
                          </span>
                        </button>
                      );
                    })}
                    {autos.length === 0 && (
                      <p className="text-xs text-gray-400 border border-dashed border-gray-300 rounded-2xl px-4 py-4 text-center">
                        Sin autos registrados — los datos quedan asociados solo al piloto
                      </p>
                    )}
                  </div>
                  {showFormAuto && (
                    <div className="mt-2 bg-white border border-gray-300 rounded-2xl px-4 py-3 space-y-2">
                      <div className="flex gap-2">
                        <input placeholder="Marca" value={autoMarca} onChange={e => setAutoMarca(e.target.value)}
                          className="flex-1 min-w-0 border border-gray-300 rounded-lg px-2.5 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-400" />
                        <input placeholder="Modelo" value={autoModelo} onChange={e => setAutoModelo(e.target.value)}
                          className="flex-1 min-w-0 border border-gray-300 rounded-lg px-2.5 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-400" />
                      </div>
                      <button onClick={guardarAutoNuevo}
                        className="w-full bg-indigo-600 text-white text-sm font-semibold py-2.5 rounded-xl hover:bg-indigo-700 transition">
                        Guardar auto
                      </button>
                    </div>
                  )}
                  <p className="text-xs text-gray-400 mt-2 px-1 leading-relaxed">
                    El auto activo recibe los km y minutos de cada sesión. Sin auto activo, los datos quedan asociados solo al piloto.
                  </p>
                </div>

                {/* Estadísticas en pista */}
                <div>
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">Estadísticas en pista</p>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      [String(st?.eventos ?? "—"), "eventos"],
                      [String(st?.minutos ?? "—"), "min en pista"],
                      [String(st?.km ?? "—"), "km recorridos"],
                      [st ? `${st.velMax}` : "—", "vel. máx (km/h)"],
                    ].map(([v, l]) => (
                      <div key={l} className="bg-white border border-gray-200 rounded-2xl px-3 py-3 text-center">
                        <p className="text-2xl font-black text-gray-900 tabular-nums leading-none">{v}</p>
                        <p className="text-xs text-gray-400 mt-1">{l}</p>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 bg-white border border-gray-200 rounded-2xl px-4 py-3.5">
                    <div className="flex items-baseline justify-between">
                      <p className="text-sm font-semibold text-gray-900">⭐ Experiencia total</p>
                      <p className="text-sm text-gray-500"><span className="font-bold text-gray-900 tabular-nums">{xp.toLocaleString("es-CL")}</span> XP · Nivel {nivel}</p>
                    </div>
                    <div className="mt-2 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                      <div className="h-full bg-amber-500 rounded-full transition-all" style={{ width: `${pctNivel}%` }} />
                    </div>
                    <p className="text-xs text-gray-400 mt-1.5">
                      {paraSiguiente} XP para nivel {nivel + 1} · suma eventos, minutos y km de todo tu historial
                    </p>
                  </div>
                </div>

                {/* Historial por auto */}
                {st && st.porAuto.length > 0 && (
                  <div>
                    <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">Historial por auto</p>
                    <div className="bg-white border border-gray-200 rounded-2xl divide-y divide-gray-100">
                      {st.porAuto.map(r => (
                        <div key={r.vehiculo_id ?? "sin-auto"} className="flex items-center gap-3 px-4 py-2.5">
                          <span className="text-sm flex-shrink-0">{r.vehiculo_id ? "🚗" : "👤"}</span>
                          <span className="flex-1 text-xs font-medium text-gray-700 truncate">
                            {nombreAuto(r.vehiculo_id)}
                            {r.vehiculo_id && r.vehiculo_id === autoActivoId && (
                              <span className="text-indigo-600 font-semibold"> · activo</span>
                            )}
                          </span>
                          <span className="text-xs text-gray-500 tabular-nums">{Math.round(r.km * 10) / 10} km</span>
                          <span className="text-xs text-gray-500 tabular-nums w-14 text-right">{r.minutos} min</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {!habilitado && (
                  <button onClick={() => setStage("prueba")} className="w-full bg-indigo-600 text-white py-3 rounded-2xl font-semibold hover:bg-indigo-700 transition">
                    Ir a la prueba de conocimientos →
                  </button>
                )}

                <button onClick={handleCerrarSesion} className="w-full border border-red-200 text-red-500 py-3 rounded-2xl text-sm font-medium hover:bg-red-50 transition">
                  Cerrar sesión
                </button>
              </div>
              );
  };

  // ── Render compartido: Reglas ──
  const renderReglamento = () => (
              <div className="px-4 py-4 space-y-3 pb-8">
                {/* Header */}
                <div className="bg-gray-900 border border-gray-800 rounded-2xl px-4 py-3">
                  <p className="text-white text-xs font-bold uppercase tracking-widest mb-0.5">Reglamento TCC 2026</p>
                  <p className="text-gray-500 text-xs">Turismo Carretera Chileno · Documento oficial de temporada</p>
                </div>

                {/* Protocolo de banderas — mantiene diseño original */}
                <div className="bg-gray-900 border border-gray-800 rounded-2xl overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-gray-800 flex items-center gap-2">
                    <span className="text-sm">🚩</span>
                    <span className="text-xs font-bold text-white uppercase tracking-wider">Protocolo de Banderas</span>
                  </div>
                  <div className="divide-y divide-gray-800">
                    {BANDERAS_INFO.map((b, i) => (
                      <div key={i} className="p-4 flex gap-3 items-start">
                        <div className={`${b.color} w-4 h-4 rounded-sm mt-0.5 flex-shrink-0`} />
                        <div>
                          <p className="text-white text-xs font-semibold">{b.nombre}</p>
                          <p className="text-gray-500 text-xs mt-0.5 leading-relaxed">{b.desc}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Resto del reglamento TCC */}
                {REGLAMENTO_TCC.filter(s => s.titulo !== "Protocolo de banderas").map((sec, si) => (
                  <div key={si} className="bg-gray-900 border border-gray-800 rounded-2xl overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-gray-800 flex items-center gap-2">
                      <span className="text-sm">{sec.icono}</span>
                      <span className="text-xs font-bold text-white uppercase tracking-wider">{sec.titulo}</span>
                    </div>
                    <div className="divide-y divide-gray-800/60">
                      {sec.items.map((item, ii) => (
                        <div key={ii} className="px-4 py-2.5 text-xs text-gray-400 leading-relaxed">
                          {item}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}

                <div className="bg-gray-900 border border-gray-800 rounded-2xl p-4 text-xs text-gray-600">
                  📋 Reglamento Deportivo y Técnico TCC 2026 · Documento final de trabajo
                </div>
              </div>
  );

  // ── Render compartido: barra de navegación inferior ──
  const renderBottomNav = () => !enConduccion && (
            <div className="border-t border-gray-200 bg-white flex items-center justify-around px-1 py-1.5">
              {([
                { id: "main",        emoji: "🏁", label: "Pista"    },
                { id: "perfil",      emoji: "👤", label: "Perfil"   },
                { id: "reglamento",  emoji: "📄", label: "Reglas"   },
              ] as { id: SecView; emoji: string; label: string }[]).map(item => (
                <button
                  key={item.id}
                  onClick={() => setSecView(item.id)}
                  className={`flex flex-col items-center gap-0.5 px-4 py-1.5 rounded-xl transition-all ${
                    secView === item.id ? "text-indigo-700" : "text-gray-400 hover:text-gray-600"
                  }`}
                >
                  <span className="text-xl">{item.emoji}</span>
                  <span className="text-xs font-medium">{item.label}</span>
                </button>
              ))}
            </div>
  );

  const handleLogin = async () => {
    setError(""); setLoading(true);
    const result = await loginPiloto(loginEmail, loginPassword);
    if (result.error) { setError(result.error); setLoading(false); return; }
    const data = await getPiloto();
    setPilotoData(data);
    setEstadoPiloto(!TRAMITES_INGRESO || data?.prueba_aprobada ? "habilitado" : "deshabilitado");
    // Directo a eventos: la prueba se rinde al entrar a cada campeonato
    cargarCampeonatos();
    if (data?.id) { cargarMisInscripciones(data.id); cargarPruebasCampeonato(data.id); }
    setStage("eventos");
    setLoading(false);
  };
  const handleRegistro = async () => {
    if (!todosChecks) return;
    setError(""); setLoading(true);
    const result = await registrarPiloto({ email: regEmail, password: regPassword, nombre: regNombre, rut: regRut, telefono: regTelefono });
    if (result.error) { setError(result.error); setLoading(false); return; }
    const piloto = await getPiloto();
    if (piloto) {
      setPilotoData(piloto);
      for (const auto of autos) { if (auto.marca && auto.modelo) await agregarVehiculo(piloto.id, auto.marca, auto.modelo); }
    }
    // Registro directo a eventos: la prueba se rinde al entrar a cada campeonato
    setEstadoPiloto(TRAMITES_INGRESO ? "deshabilitado" : "habilitado");
    cargarCampeonatos();
    if (piloto?.id) { cargarMisInscripciones(piloto.id); cargarPruebasCampeonato(piloto.id); }
    setStage("eventos"); setLoading(false);
  };
  const handleCerrarSesion = async () => {
    await cerrarSesion(); setPilotoData(null); setStage("login");
    setLoginEmail(""); setLoginPassword(""); setEstadoPiloto("deshabilitado");
    setEventoActivo(null); setCampeonatosDisp([]); setFechasDisp([]);
  };

  const volverAEventos = () => {
    setSecView("main");
    setEventoActivo(null);
    setEventView("campeonatos");
    setSelectedCampId(null);
    setFechasDisp([]);
    cargarCampeonatos();
    if (pilotoData?.id) cargarMisInscripciones(pilotoData.id);
    setStage("eventos");
  };

  // ── Valores derivados ──
  const incorrectas  = evaluado ? PREGUNTAS.filter((p, i) => respuestas[i] !== p.correcta).length : 0;
  const todosChecks  = TRAMITES_INGRESO ? checks.every(Boolean) : true;
  const nombreMostrar = pilotoData?.nombre || "Piloto";
  const iniciales    = nombreMostrar.split(" ").map((n: string) => n[0]).join("").slice(0, 2).toUpperCase();
  const vehiculoMostrar = pilotoData?.vehiculos?.[0]
    ? `${pilotoData.vehiculos[0].marca} ${pilotoData.vehiculos[0].modelo}`
    : "Sin vehículo registrado";

  const semaforo = {
    deshabilitado: { label: "No habilitado", bg: "bg-red-600",    text: "text-white", dot: "🔴" },
    pendiente:     { label: "Pendiente",      bg: "bg-amber-500",  text: "text-white", dot: "🟠" },
    habilitado:    { label: "Habilitado",     bg: "bg-green-600",  text: "text-white", dot: "🟢" },
  }[estadoPiloto];

  // Semáforo GPS — 2 zonas visibles: pista o boxes
  // (el recinto se registra internamente pero no se muestra)
  const semaforoGPS =
    gpsEnPista === true
      ? { label: "En pista",     bg: "bg-green-600",  text: "text-white",    dot: "🟢" }
      : (gpsEnPista === false || gpsEnRecinto !== null)
      ? { label: "Boxes",        bg: "bg-orange-500", text: "text-white",    dot: "🟠" }
      : { label: "GPS…",         bg: "bg-gray-700",   text: "text-gray-300", dot: "⚪" };

  // ── Task #58: jerarquía de banderas ──────────────────────────
  // Prioridad: cuadros > roja > bandera personal > bandera del sector > bandera global
  const sectorActual = (() => {
    if (posicionVencida) return null;                             // no se resuelve con un dato viejo
    if (!posPiloto || posPiloto.dentro !== true) return null;     // solo si está dentro de pista
    if (trazado.length < 2 || sectores.length === 0) return null;
    const idx = findClosestIdx(posPiloto.lat, posPiloto.lng, trazado);
    return sectores.find(s => sectorContienePunto(idx, s.punto_inicio, s.punto_fin)) || null;
  })();

  // ── Sin saber dónde estoy, no me callo: escalo ───────────────
  // La bandera de sector necesita la posición del teléfono, que es justo lo que
  // muere en las caídas del GPS — y la amarilla automática ES una bandera de
  // sector. El evento que tumba el GPS era el mismo cuya advertencia el piloto
  // después no podía recibir.
  //
  // Si la posición venció y la última que hubo decía "en pista", se muestra la
  // bandera MÁS GRAVE que haya en cualquier sector. Una amarilla de más cuesta
  // una vuelta lenta; una amarilla de menos cuesta un choque.
  const GRAVEDAD_SECTOR = ["roja", "rayas", "amarilla_doble", "amarilla"];
  const banderaEnAlgunSector =
    GRAVEDAD_SECTOR.find(b => sectores.some(s => s.bandera === b)) ?? null;
  // Solo si lo último que supimos es que estaba EN PISTA: a quien está en el
  // paddock con la app abierta no se le inventa una bandera.
  const sectorIncierto =
    posicionVencida && posPiloto?.dentro === true && banderaEnAlgunSector != null;

  const banderaSector =
    sectorActual && sectorActual.bandera !== "verde" ? sectorActual.bandera
    : sectorIncierto ? banderaEnAlgunSector
    : null;

  // La bandera azul automática se ubica DEBAJO de la personal: si el director
  // pone una bandera a mano, esa manda y la automática no la pisa. Se enciende
  // y se apaga sola según el cálculo de gaps (se apaga cuando lo adelantaron).
  const azulAutomatica = misGaps?.azul ? "azul" : null;

  // En carrera la bandera a cuadros NO cae para todos al mismo tiempo: cae para
  // cada piloto cuando ÉL cruza la meta. Cuando pasa el primero, los demás
  // siguen girando y recién terminan en su propio cruce. Por eso esta es una
  // bandera personal y no la global que pone el director: le dice a este piloto
  // que su carrera terminó, no que terminó la carrera.
  const cuadrosPropia = misGaps?.fin === true;

  // La vuelta de formación reemplaza SOLO al verde, que es el que significa
  // "pista libre". Cualquier otra bandera sigue mandando: si durante la
  // formación hay una amarilla de sector o una roja, eso es lo que hay que ver.
  const baseGlobal = estadoPista.bandera === "verde" && enFormacion
    ? "formacion" : estadoPista.bandera;

  const banderaEfectiva =
    estadoPista.bandera === "cuadros" || cuadrosPropia ? "cuadros"
    : estadoPista.bandera === "roja"  ? "roja"
    : banderaPersonal                 ? banderaPersonal
    : azulAutomatica                  ? azulAutomatica
    : banderaSector                   ? banderaSector
    : baseGlobal;

  // ── Sin contacto: reemplaza lo que tranquiliza, nunca lo que advierte ──
  // Si no se puede asegurar que la pantalla esté al día, el verde es una
  // mentira: se reemplaza. Pero una amarilla o una roja vieja siguen siendo la
  // mejor información que hay, así que esas se mantienen y el aviso va al lado.
  // Nunca se baja una advertencia a "sin contacto".
  const sinContacto = !contacto.hay;
  const tranquiliza = banderaEfectiva === "verde" || banderaEfectiva === "formacion";
  const banderaMostrada = sinContacto && tranquiliza ? "sin_contacto" : banderaEfectiva;

  // ── Registro de la bandera que este teléfono realmente muestra ──
  // Hasta el 4-10-2026 no quedaba rastro de lo que veía el piloto. Cuando Iván
  // del Pino reportó una bandera azul yendo segundo hubo que deducir la causa
  // cruzando trazas, y la respuesta tardó dos días. Con esto, la próxima vez se
  // lee en el log de Dirección.
  //
  // Solo se escribe en los CAMBIOS, no cada segundo: en una tanda entera son
  // unas pocas decenas de filas por piloto.
  // ── Lo que este teléfono informa de sí mismo ──────────────────
  // Tres cosas que la pantalla del panel no puede deducir y solo sabe el
  // aparato: qué bandera está pintando, cuánta batería le queda y si la app
  // sigue al frente. Viajan en el mensaje de posición que ya se manda a 1 Hz,
  // así que no cuestan ni un mensaje ni un byte de almacenamiento.
  const banderaVistaRef = useRef<string | null>(null);
  const bateriaRef      = useRef<number | null>(null);
  const focoRef         = useRef<boolean>(true);

  useEffect(() => {
    // La batería es una lectura local: el sistema operativo ya tiene el dato,
    // no enciende nada ni consulta la red. Se escucha el evento en vez de
    // preguntar en bucle.
    let bat: any = null;
    const leer = () => { bateriaRef.current = bat ? Math.round(bat.level * 100) : null; };
    const api = (navigator as any).getBattery?.();
    if (api?.then) api.then((b: any) => {
      bat = b; leer();
      b.addEventListener?.("levelchange", leer);
    }).catch(() => { /* aparato que no la informa: queda en null */ });

    // Foco: cuando entra una llamada o el piloto se cambia de app, la página
    // deja de estar visible. No se puede VER la notificación, pero sí saber
    // que algo tapó la pantalla, que es el dato que importa.
    const verFoco = () => { focoRef.current = document.visibilityState === "visible"; };
    verFoco();
    document.addEventListener("visibilitychange", verFoco);
    return () => {
      document.removeEventListener("visibilitychange", verFoco);
      bat?.removeEventListener?.("levelchange", leer);
    };
  }, []);

  const banderaLogRef = useRef<string | null>(null);
  banderaVistaRef.current = banderaMostrada;   // lo que se está pintando ahora
  useEffect(() => {
    if (stage !== "app" || !pilotoData?.id || !eventoActivo?.fechaId) return;
    const previa = banderaLogRef.current;
    if (previa === banderaMostrada) return;
    banderaLogRef.current = banderaMostrada;
    if (previa === null) return;   // primera lectura: no es un cambio
    const motivo =
      banderaMostrada === "sin_contacto"    ? "no le está llegando el estado"
      : cuadrosPropia && banderaMostrada === "cuadros" ? "su propia meta"
      : banderaPersonal === banderaMostrada ? "personal del director"
      : azulAutomatica === banderaMostrada  ? "automática: lo están doblando"
      : banderaSector === banderaMostrada   ? "sector"
      : "global";
    registrarLog({
      fecha_id:  eventoActivo.fechaId,
      piloto_id: pilotoData.id,
      tipo:      "bandera_vista",
      descripcion: `📱 ${nombreMostrar} ve ${banderaMostrada.toUpperCase()} (${motivo})`,
    });
  }, [banderaMostrada]); // eslint-disable-line react-hooks/exhaustive-deps

  const flagEsPersonal = !!banderaPersonal && banderaMostrada === banderaPersonal;
  const flag = FLAG_CONFIG[banderaMostrada] || FLAG_CONFIG.verde;
  const habilitado = estadoPiloto === "habilitado";

  // ─────────────────────────────────────────────────────────────
  return (
    <div>

      {/* ══════════════════════════════════════════════════════
          STAGES: LOGIN / REGISTRO / PRUEBA  (diseño original)
      ══════════════════════════════════════════════════════ */}
      {(stage === "login" || stage === "registro" || stage === "prueba") && (
        <div className="min-h-screen bg-gray-100 flex items-start justify-center p-4">
          <div className="w-full max-w-lg bg-white rounded-2xl shadow overflow-hidden">

            {/* Header */}
            <div className="bg-indigo-700 text-white px-5 py-4 flex items-center gap-3">
              <span className="text-2xl">🏎</span>
              <div>
                <div className="font-semibold text-sm">Autódromo App</div>
                <div className="text-xs opacity-75">
                  {stage === "login"    && "Acceso"}
                  {stage === "registro" && `Registro — Paso ${regPaso} de 2`}
                  {stage === "prueba"   && "Prueba de conocimientos"}
                </div>
              </div>
            </div>

            {/* Barra de progreso */}
            {(stage === "registro" || stage === "prueba") && (
              <div className="h-1 bg-gray-200">
                <div className="h-1 bg-indigo-600 transition-all" style={{ width: stage === "registro" ? (regPaso === 1 ? "33%" : "66%") : "100%" }} />
              </div>
            )}

            <div className="p-5">

              {/* ─ LOGIN ─ */}
              {stage === "login" && (
                <div className="space-y-5">
                  <div className="text-center space-y-1">
                    <div className="text-lg font-semibold">Bienvenido</div>
                    <div className="text-sm text-gray-500">Ingresa con tu cuenta de piloto</div>
                  </div>
                  <div className="space-y-3">
                    <div>
                      <label className="text-xs text-gray-700 font-medium">Correo electrónico</label>
                      <input className="mt-1 w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" type="email" placeholder="tu@correo.cl" value={loginEmail} onChange={e => setLoginEmail(e.target.value)} />
                    </div>
                    <div>
                      <label className="text-xs text-gray-700 font-medium">Contraseña</label>
                      <input className="mt-1 w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" type="password" placeholder="••••••••" value={loginPassword} onChange={e => setLoginPassword(e.target.value)} onKeyDown={e => e.key === "Enter" && handleLogin()} />
                    </div>
                    {error && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-xl px-3 py-2">{error}</div>}
                    <button onClick={handleLogin} disabled={loading} className="w-full bg-indigo-600 text-white py-2.5 rounded-xl font-semibold text-sm hover:bg-indigo-700 transition disabled:opacity-60">
                      {loading ? "Ingresando..." : "Ingresar"}
                    </button>
                  </div>
                  <div className="text-center text-sm text-gray-500">
                    ¿Sin cuenta?{" "}
                    <button onClick={() => { setStage("registro"); setRegPaso(1); setError(""); }} className="text-indigo-600 font-semibold hover:underline">
                      Regístrate aquí
                    </button>
                  </div>
                </div>
              )}

              {/* ─ REGISTRO PASO 1 ─ */}
              {stage === "registro" && regPaso === 1 && (
                <div className="space-y-4">
                  <div className="text-sm font-semibold text-gray-700">Datos personales</div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs text-gray-700">Nombre completo <span className="text-red-500">*</span></label>
                      <input className="mt-1 w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" type="text" placeholder="Felipe Schmauk" value={regNombre} onChange={e => setRegNombre(e.target.value)} />
                    </div>
                    <div>
                      <label className="text-xs text-gray-700">RUT <span className="text-red-500">*</span></label>
                      <input className="mt-1 w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" type="text" placeholder="12.345.678-9" value={regRut} onChange={e => setRegRut(e.target.value)} />
                    </div>
                    <div>
                      <label className="text-xs text-gray-700">Correo <span className="text-red-500">*</span></label>
                      <input className="mt-1 w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" type="email" placeholder="tu@correo.cl" value={regEmail} onChange={e => setRegEmail(e.target.value)} />
                    </div>
                    <div>
                      <label className="text-xs text-gray-700">Teléfono <span className="text-red-500">*</span></label>
                      <input className="mt-1 w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" type="text" placeholder="+56 9 1234 5678" value={regTelefono} onChange={e => setRegTelefono(e.target.value)} />
                    </div>
                  </div>
                  <div>
                    <label className="text-xs text-gray-700">Contraseña <span className="text-red-500">*</span></label>
                    <input className="mt-1 w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" type="password" placeholder="Mínimo 8 caracteres" value={regPassword} onChange={e => setRegPassword(e.target.value)} />
                  </div>
                  <div className="border-t pt-4">
                    <div className="flex items-center justify-between mb-3">
                      <div className="text-sm font-semibold text-gray-700">Vehículos <span className="text-xs font-normal text-gray-400 bg-gray-100 px-2 py-0.5 rounded-full ml-1">opcional</span></div>
                      <button onClick={agregarAuto} className="text-xs bg-indigo-50 text-indigo-700 border border-indigo-200 px-3 py-1.5 rounded-lg font-medium hover:bg-indigo-100 transition">+ Agregar vehículo</button>
                    </div>
                    <div className="space-y-3">
                      {autos.map((auto, idx) => (
                        <div key={auto.id} className="bg-gray-50 rounded-xl p-3 border">
                          <div className="flex items-center justify-between mb-2">
                            <span className="text-xs font-medium text-gray-500">Vehículo {idx + 1}</span>
                            {autos.length > 1 && <button onClick={() => eliminarAuto(auto.id)} className="text-xs text-red-500 hover:text-red-700">✕ Eliminar</button>}
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <input className="border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" placeholder="Marca" value={auto.marca} onChange={e => updateAuto(auto.id, "marca", e.target.value)} />
                            <input className="border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" placeholder="Modelo" value={auto.modelo} onChange={e => updateAuto(auto.id, "modelo", e.target.value)} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="flex gap-2 pt-2">
                    <button onClick={() => { setStage("login"); setError(""); }} className="border rounded-xl px-4 py-2.5 text-sm font-medium hover:bg-gray-50 transition">← Volver</button>
                    <button
                      onClick={() => (TRAMITES_INGRESO ? setRegPaso(2) : handleRegistro())}
                      disabled={loading}
                      className="flex-1 bg-indigo-600 text-white rounded-xl py-2.5 text-sm font-semibold hover:bg-indigo-700 transition disabled:opacity-60"
                    >
                      {TRAMITES_INGRESO ? "Continuar →" : loading ? "Creando cuenta..." : "Crear cuenta ✓"}
                    </button>
                  </div>
                </div>
              )}

              {/* ─ REGISTRO PASO 2 ─ */}
              {TRAMITES_INGRESO && stage === "registro" && regPaso === 2 && (
                <div className="space-y-4">
                  <div className="text-sm font-semibold text-gray-700">Términos y condiciones</div>
                  <div className="bg-gray-50 rounded-xl p-4 text-xs text-gray-600 leading-relaxed border">
                    Al registrarte confirmas que has leído el reglamento del autódromo y aceptas las normas de seguridad, el protocolo de banderas, la política de cobro por minuto y las condiciones de acceso a pista.
                  </div>
                  <div className="space-y-3">
                    {[
                      "Acepto el reglamento interno del autódromo y las condiciones del evento",
                      "He leído y entiendo el protocolo de seguridad y el sistema de banderas",
                      "Entiendo que el cobro por minuto es automático y solo puede pausarlo el director de pista",
                    ].map((txt, i) => (
                      <label key={i} className="flex items-start gap-3 cursor-pointer text-sm text-gray-700">
                        <input type="checkbox" checked={checks[i]} onChange={() => toggleCheck(i)} className="mt-0.5 accent-indigo-600" />
                        {txt}
                      </label>
                    ))}
                  </div>
                  {!todosChecks && (
                    <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-700">
                      ⚠ Debes aceptar todas las condiciones para continuar.
                    </div>
                  )}
                  <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 text-xs text-blue-700">
                    📋 Al inscribirte en un campeonato deberás completar una prueba de conocimientos del reglamento del evento.
                  </div>
                  {error && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-xl px-3 py-2">{error}</div>}
                  <div className="flex gap-2 pt-2">
                    <button onClick={() => setRegPaso(1)} className="border rounded-xl px-4 py-2.5 text-sm font-medium hover:bg-gray-50 transition">← Volver</button>
                    <button onClick={handleRegistro} disabled={!todosChecks || loading} className={`flex-1 rounded-xl py-2.5 text-sm font-semibold transition ${todosChecks && !loading ? "bg-indigo-600 text-white hover:bg-indigo-700" : "bg-gray-200 text-gray-400 cursor-not-allowed"}`}>
                      {loading ? "Creando cuenta..." : "Crear cuenta ✓"}
                    </button>
                  </div>
                </div>
              )}

              {/* ─ PRUEBA ─ */}
              {stage === "prueba" && (
                <div className="space-y-4">
                  <div className="flex border-b -mx-5 px-5">
                    {(["prueba", "reglamento"] as const).map(t => (
                      <button key={t} onClick={() => setSubTab(t)} className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-all ${subTab === t ? "border-indigo-600 text-indigo-700" : "border-transparent text-gray-500 hover:text-gray-700"}`}>
                        {t === "prueba" ? "📋 Prueba" : "📄 Reglamento"}
                      </button>
                    ))}
                  </div>

                  {subTab === "reglamento" && (
                    <div className="space-y-4">
                      <div className="bg-indigo-50 border border-indigo-100 rounded-xl px-4 py-3 text-sm text-indigo-700 font-medium">
                        📖 Lee el reglamento TCC 2026 antes de rendir la prueba.
                      </div>

                      {/* Secciones del reglamento TCC */}
                      {REGLAMENTO_TCC.map((sec, si) => (
                        <div key={si} className="border border-gray-200 rounded-xl overflow-hidden">
                          <div className="bg-gray-50 px-4 py-2.5 flex items-center gap-2">
                            <span className="text-base">{sec.icono}</span>
                            <span className="text-sm font-semibold text-gray-800">{sec.titulo}</span>
                          </div>
                          <div className="divide-y divide-gray-100">
                            {sec.items.map((item, ii) => (
                              <div key={ii} className="px-4 py-2.5 text-xs text-gray-600 leading-relaxed">
                                {item}
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}

                      <button onClick={() => setSubTab("prueba")} className="w-full bg-indigo-600 text-white py-2.5 rounded-xl text-sm font-semibold hover:bg-indigo-700 transition">
                        Ir a la prueba →
                      </button>
                    </div>
                  )}

                  {subTab === "prueba" && (
                    <div className="space-y-4">

                      {/* ── Banner: prueba en construcción ── */}
                      <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-4 text-center space-y-1">
                        <div className="text-2xl">🚧</div>
                        <p className="text-sm font-semibold text-amber-800">Prueba de conocimientos en desarrollo</p>
                        <p className="text-xs text-amber-700 leading-relaxed">
                          Próximamente deberás completar esta evaluación al inscribirte en un campeonato.
                          Por ahora puedes acceder directamente a la plataforma.
                        </p>
                      </div>

                      {/* Preguntas visibles pero deshabilitadas — preview de lo que vendrá */}
                      <div className="space-y-3 opacity-40 pointer-events-none select-none">
                        {PREGUNTAS.slice(0, 3).map((p, qi) => (
                          <div key={qi} className="border rounded-xl p-4 space-y-3">
                            <div className="text-xs text-gray-400">Pregunta {qi + 1} de {PREGUNTAS.length}</div>
                            <div className="text-sm font-medium text-gray-700">{p.pregunta}</div>
                            <div className="space-y-2">
                              {p.opciones.map((op, oi) => (
                                <div key={oi} className="w-full text-left border rounded-xl px-3 py-2.5 text-sm flex items-center gap-3 bg-white">
                                  <span className="w-5 h-5 rounded-full border flex items-center justify-center text-xs font-medium flex-shrink-0">
                                    {String.fromCharCode(65 + oi)}
                                  </span>
                                  {op}
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                        <div className="border border-dashed rounded-xl px-4 py-3 text-center text-xs text-gray-400">
                          + {PREGUNTAS.length - 3} preguntas más
                        </div>
                      </div>

                      {/* Botón de acceso directo */}
                      <div className="border-t pt-4 space-y-2">
                        <button
                          onClick={async () => {
                            setLoading(true);
                            setEstadoPiloto("habilitado");
                            const piloto = await getPiloto();
                            if (piloto) {
                              await aprobarPrueba(piloto.id);
                              setPilotoData({ ...piloto, prueba_aprobada: true });
                              if (pendingEvento?.fecha.campeonato_id) {
                                await registrarPruebaCampeonato(piloto.id, pendingEvento.fecha.campeonato_id);
                              }
                            }
                            cargarCampeonatos();
                            if (piloto) cargarMisInscripciones(piloto.id);
                            continuarTrasPrueba();
                            setLoading(false);
                          }}
                          disabled={loading}
                          className="w-full bg-indigo-600 text-white py-3 rounded-xl text-sm font-semibold hover:bg-indigo-700 transition disabled:opacity-60"
                        >
                          {loading ? "Accediendo..." : "Confirmar y acceder a la plataforma →"}
                        </button>
                        <p className="text-xs text-gray-400 text-center">
                          La prueba será obligatoria al momento de inscribirse en un campeonato.
                        </p>
                      </div>

                    </div>
                  )}
                </div>
              )}

            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════
          STAGE: EVENTOS — Selector de campeonato y fecha
      ══════════════════════════════════════════════════════ */}
      {stage === "eventos" && (() => {
        const TIPO_LABEL = { racing: "Racing", track_day: "Track Day", entrenamiento: "Entreno" };
        const TIPO_COLOR = {
          racing:        "bg-red-600 text-white",
          track_day:     "bg-blue-600 text-white",
          entrenamiento: "bg-emerald-600 text-white",
        };
        const INSC_BADGE: Record<string, { label: string; cls: string }> = {
          solicitado:    { label: "Pendiente de aprobación", cls: "bg-amber-100 text-amber-700 border-amber-200" },
          inscrito:      { label: "Aprobado · pago pendiente", cls: "bg-blue-100 text-blue-700 border-blue-200" },
          confirmado:    { label: "✓ Confirmado",             cls: "bg-green-100 text-green-700 border-green-200" },
          en_pista:      { label: "En pista",                 cls: "bg-green-200 text-green-800 border-green-300" },
          rechazado:     { label: "Solicitud rechazada",      cls: "bg-red-100 text-red-600 border-red-200" },
        };

        const campSeleccionado = campeonatosDisp.find(c => c.id === selectedCampId);

        return (
          <div className="min-h-screen bg-gray-950 text-white flex flex-col" style={{ maxWidth: 480, margin: "0 auto" }}>

            {/* Header */}
            <div className="bg-gray-900 border-b border-gray-800 px-5 flex items-center justify-between"
              style={{ paddingTop: "max(1rem, env(safe-area-inset-top))", paddingBottom: "1rem" }}>
              <div className="flex items-center gap-3">
                {eventView === "fechas" ? (
                  <button onClick={() => { setEventView("campeonatos"); setSelectedCampId(null); setFechasDisp([]); }}
                    className="text-gray-400 hover:text-white text-lg transition">←</button>
                ) : (
                  <span className="text-xl">🏁</span>
                )}
                <div>
                  <p className="font-bold text-sm leading-none">
                    {eventView === "campeonatos" ? "Eventos disponibles" : campSeleccionado?.nombre}
                  </p>
                  <p className="text-xs text-gray-400 mt-0.5 leading-none">
                    {eventView === "campeonatos"
                      ? `Hola, ${pilotoData?.nombre?.split(" ")[0] || "Piloto"}`
                      : `Temporada ${campSeleccionado?.temporada}`}
                  </p>
                </div>
              </div>
              <button onClick={handleCerrarSesion} className="text-xs text-gray-500 hover:text-gray-300 transition">Salir</button>
            </div>

            {secView === "perfil" && (
              <div className="flex-1 overflow-y-auto bg-gray-100 text-gray-900">{renderPerfil()}</div>
            )}
            {secView === "reglamento" && (
              <div className="flex-1 overflow-y-auto">{renderReglamento()}</div>
            )}
            <div className={`flex-1 overflow-y-auto p-4 space-y-3 ${secView !== "main" ? "hidden" : ""}`}>

              {/* ── Vista campeonatos ── */}
              {eventView === "campeonatos" && (
                <>
                  {campeonatosDisp.length === 0 ? (
                    <div className="text-center py-16 text-gray-600 text-sm">
                      <p className="text-3xl mb-3">🏎</p>
                      <p>No hay campeonatos disponibles</p>
                    </div>
                  ) : campeonatosDisp.map(camp => (
                    <button key={camp.id}
                      onClick={() => { setSelectedCampId(camp.id); cargarFechas(camp.id); setEventView("fechas"); }}
                      className="w-full text-left bg-gray-900 border border-gray-800 rounded-2xl p-4 hover:border-gray-600 transition-colors active:scale-[0.98]">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-bold text-sm">{camp.nombre}</p>
                          <p className="text-xs text-gray-400 mt-0.5">Temporada {camp.temporada}</p>
                          {camp.descripcion && <p className="text-xs text-gray-500 mt-1">{camp.descripcion}</p>}
                        </div>
                        <span className="text-gray-600 text-lg">›</span>
                      </div>
                    </button>
                  ))}
                </>
              )}

              {/* ── Vista fechas ── */}
              {eventView === "fechas" && (
                <>
                  {fechasDisp.length === 0 ? (
                    <div className="text-center py-16 text-gray-600 text-sm">
                      <p className="text-3xl mb-3">📅</p>
                      <p>No hay fechas disponibles en este campeonato</p>
                    </div>
                  ) : fechasDisp.map(fecha => {
                    const esBorrador = fecha.estado === "borrador";
                    const insc = misInscripciones.find(i => i.fecha_id === fecha.id);
                    // Marcha blanca: destraba también a quien ya tenía una
                    // solicitud pendiente de antes de encender el interruptor
                    const libre = !!fecha.inscripcion_libre;
                    const entraPorLibre = !!insc && libre && insc.estado !== "rechazado";
                    const puedeEntrar = (insc && ["confirmado","en_pista"].includes(insc.estado)) || entraPorLibre;
                    // Con marcha blanca el badge "Solicitado" contradice al botón de entrar
                    const badge = insc && !entraPorLibre ? INSC_BADGE[insc.estado] : null;
                    const tipo = fecha.tipo as keyof typeof TIPO_LABEL;

                    return (
                      <div key={fecha.id} className={`border rounded-2xl p-4 space-y-3 ${
                        esBorrador
                          ? "bg-gray-900/50 border-gray-800/60 opacity-75"
                          : "bg-gray-900 border-gray-800"
                      }`}>
                        {/* Info fecha */}
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="font-bold text-sm">{fecha.nombre}</p>
                              <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${TIPO_COLOR[tipo]}`}>
                                {TIPO_LABEL[tipo]}
                              </span>
                              {esBorrador && (
                                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-gray-800 text-gray-500 border border-gray-700">
                                  Próximamente
                                </span>
                              )}
                              {libre && !esBorrador && (
                                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-950 text-amber-400 border border-amber-800">
                                  Inscripción libre
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-gray-400 mt-1">
                              📅 {new Date(fecha.fecha_evento + "T12:00:00").toLocaleDateString("es-CL", { weekday: "long", day: "numeric", month: "long" })}
                            </p>
                            {fecha.autodromo && <p className="text-xs text-gray-500">📍 {fecha.autodromo}{fecha.trazado ? ` · ${fecha.trazado}` : ""}</p>}
                            <p className="text-xs text-gray-600 mt-0.5">👥 {fecha.cupos_max} cupos máx.</p>
                          </div>
                        </div>

                        {/* Si es borrador: solo info, sin acciones */}
                        {!esBorrador && (
                          <>
                            {/* Estado de inscripción */}
                            {badge && insc?.estado !== "inscrito" && (
                              <div className={`border rounded-xl px-3 py-2 text-xs font-medium ${badge.cls}`}>
                                {badge.label}
                              </div>
                            )}

                            {/* Estado inscrito: botón de pago */}
                            {insc?.estado === "inscrito" && (
                              <button
                                onClick={() => setModalPago({ fechaNombre: fecha.nombre })}
                                className="w-full border border-blue-500 bg-blue-950 text-blue-300 rounded-xl px-4 py-3 text-sm font-semibold flex items-center justify-between hover:bg-blue-900 active:scale-[0.98] transition">
                                <span>✓ Aprobado · Pago pendiente</span>
                                <span className="text-blue-400 text-xs font-bold">Pagar →</span>
                              </button>
                            )}

                            <div className="flex gap-2">
                              {puedeEntrar && (
                                <button
                                  onClick={() => entrarAlEvento(insc!, fecha, campSeleccionado?.nombre || "")}
                                  className="flex-1 bg-white text-gray-900 font-bold py-3 rounded-xl text-sm hover:bg-gray-100 active:scale-[0.98] transition">
                                  Entrar al evento →
                                </button>
                              )}
                              {!insc && (
                                <button
                                  onClick={() => inscribirseEnFecha(fecha, campSeleccionado?.nombre || "")}
                                  disabled={inscribiendo === fecha.id}
                                  className="flex-1 border border-gray-600 text-white font-semibold py-3 rounded-xl text-sm hover:border-gray-400 disabled:opacity-50 active:scale-[0.98] transition">
                                  {inscribiendo === fecha.id ? "Enviando…" : "Inscribirme"}
                                </button>
                              )}
                              {insc && insc.estado === "rechazado" && (
                                <p className="text-xs text-gray-600 py-2">Contactá al organizador para más información.</p>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
            </div>

            {renderBottomNav()}
          </div>
        );
      })()}

      {/* ══════════════════════════════════════════════════════
          MODAL: PAGO (próximamente)
      ══════════════════════════════════════════════════════ */}
      {modalPago && (
        <div className="fixed inset-0 z-50 flex items-end justify-center" style={{ background: "rgba(0,0,0,0.75)" }}>
          <div className="w-full max-w-lg bg-gray-950 rounded-t-3xl overflow-hidden">

            {/* Handle */}
            <div className="flex justify-center pt-3 pb-1">
              <div className="w-10 h-1 rounded-full bg-gray-700" />
            </div>

            {/* Header */}
            <div className="px-5 pt-3 pb-4 flex items-center justify-between border-b border-gray-800">
              <div>
                <p className="text-white font-bold text-base">Pago de inscripción</p>
                <p className="text-gray-400 text-xs mt-0.5">{modalPago.fechaNombre}</p>
              </div>
              <button onClick={() => setModalPago(null)} className="text-gray-500 hover:text-white text-xl transition">✕</button>
            </div>

            <div className="p-5 space-y-4 relative">

              {/* Formulario de tarjeta — deshabilitado */}
              <div className="space-y-3 opacity-40 pointer-events-none select-none">
                <div>
                  <label className="text-xs text-gray-400 font-medium uppercase tracking-wider">Número de tarjeta</label>
                  <div className="mt-1.5 bg-gray-900 border border-gray-700 rounded-xl px-4 py-3.5 text-white text-sm font-mono tracking-widest">
                    •••• •••• •••• ••••
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs text-gray-400 font-medium uppercase tracking-wider">Vencimiento</label>
                    <div className="mt-1.5 bg-gray-900 border border-gray-700 rounded-xl px-4 py-3.5 text-white text-sm font-mono">
                      MM / AA
                    </div>
                  </div>
                  <div>
                    <label className="text-xs text-gray-400 font-medium uppercase tracking-wider">CVV</label>
                    <div className="mt-1.5 bg-gray-900 border border-gray-700 rounded-xl px-4 py-3.5 text-white text-sm font-mono">
                      •••
                    </div>
                  </div>
                </div>
                <div>
                  <label className="text-xs text-gray-400 font-medium uppercase tracking-wider">Nombre en la tarjeta</label>
                  <div className="mt-1.5 bg-gray-900 border border-gray-700 rounded-xl px-4 py-3.5 text-gray-500 text-sm">
                    {pilotoData?.nombre || "Nombre Apellido"}
                  </div>
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <div className="w-5 h-5 rounded bg-gray-800 border border-gray-700" />
                  <span className="text-xs text-gray-500">Recordar tarjeta para futuros pagos</span>
                </div>
                <button className="w-full bg-indigo-600 text-white font-bold py-4 rounded-xl text-sm">
                  Pagar inscripción
                </button>
              </div>

              {/* Overlay Próximamente */}
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6">
                <div className="bg-gray-900 border border-gray-700 rounded-2xl px-6 py-5 text-center shadow-2xl">
                  <p className="text-3xl mb-2">🔒</p>
                  <p className="text-white font-bold text-base">Próximamente</p>
                  <p className="text-gray-400 text-xs mt-1.5 leading-relaxed">
                    El pago online estará disponible en breve.<br />
                    Por ahora coordiná el pago con el organizador.
                  </p>
                </div>
              </div>

            </div>

            {/* Seguridad footer */}
            <div className="px-5 pb-6 pt-1 flex items-center justify-center gap-1.5 text-gray-700 text-xs">
              <span>🔐</span>
              <span>Pago seguro con encriptación SSL</span>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════
          STAGE: APP — Vista piloto
      ══════════════════════════════════════════════════════ */}
      {stage === "app" && (
        <div className="min-h-screen bg-gray-100 text-gray-900 flex flex-col" style={{ maxWidth: 480, margin: "0 auto" }}>

          {/* Animaciones globales para notificaciones */}
          <style>{`
            @keyframes slideDownFade {
              from { transform: translateY(-100%); opacity: 0; }
              to   { transform: translateY(0);     opacity: 1; }
            }
          `}</style>

          {/* ══ NOTIFICACIÓN DEL DIRECTOR ══ */}
          {mensajeActivo && (() => {
            const BANNER_CFG = {
              info:    { bg: "bg-blue-600",   border: "border-blue-400",   emoji: "💬", label: "Dirección de Carrera" },
              warning: { bg: "bg-yellow-500", border: "border-yellow-300", emoji: "⚠️", label: "Aviso de pista" },
              danger:  { bg: "bg-red-600",    border: "border-red-400",    emoji: "🚨", label: "URGENTE" },
            };
            const bc = BANNER_CFG[mensajeActivo.tipo] || BANNER_CFG.info;
            return (
              <div
                className={`fixed top-0 left-0 right-0 ${bc.bg} border-b-2 ${bc.border} px-4 py-3 flex items-start gap-3 shadow-2xl`}
                style={{ zIndex: 3000, maxWidth: 480, margin: "0 auto", animation: "slideDownFade 0.35s ease" }}
                onClick={() => setMensajeActivo(null)}
              >
                <span className="text-2xl leading-none flex-shrink-0 mt-0.5">{bc.emoji}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-white/70 uppercase tracking-wider">{bc.label}</p>
                  <p className="text-sm font-bold text-white leading-snug mt-0.5">{mensajeActivo.texto}</p>
                </div>
                <button
                  className="text-white/60 hover:text-white text-lg leading-none flex-shrink-0 mt-0.5"
                  onClick={e => { e.stopPropagation(); setMensajeActivo(null); }}
                  aria-label="Cerrar"
                >
                  ✕
                </button>
              </div>
            );
          })()}

          {/* ══ OVERLAY PERMISO DE UBICACIÓN ══ */}
          {(gpsPermiso === "prompt" || gpsPermiso === "denied") && (
            <div
              className="fixed inset-0 flex items-center justify-center px-6"
              style={{ zIndex: 2500, background: "rgba(3,7,18,0.88)", maxWidth: 480, margin: "0 auto" }}
            >
              <div className="bg-white rounded-2xl px-6 py-7 w-full text-center shadow-2xl">
                <span className="text-5xl leading-none">📍</span>
                {gpsPermiso === "prompt" ? (
                  <>
                    <p className="text-gray-900 text-xl font-black mt-4">Activa tu ubicación</p>
                    <p className="text-gray-500 text-sm mt-2 leading-snug">
                      La app necesita tu GPS para mostrar tu velocidad, avisarte las banderas
                      de tu sector y que Dirección de Carrera te vea en pista.
                    </p>
                    <button
                      onClick={solicitarGPS}
                      disabled={gpsPidiendo}
                      className="mt-5 w-full bg-indigo-700 text-white font-bold py-3.5 rounded-xl active:scale-95 transition disabled:opacity-60"
                    >
                      {gpsPidiendo ? "Esperando GPS…" : "Compartir ubicación"}
                    </button>
                    <p className="text-gray-400 text-xs mt-3 leading-snug">
                      Cuando el teléfono pregunte, elige <b>&ldquo;Permitir&rdquo;</b>.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-gray-900 text-xl font-black mt-4">Ubicación bloqueada</p>
                    <p className="text-gray-500 text-sm mt-2 leading-snug">
                      Este navegador tiene la ubicación denegada para la app. Actívala y vuelve a intentar:
                    </p>
                    <div className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 mt-4 text-left space-y-2">
                      <p className="text-gray-700 text-xs leading-snug">
                        <b>iPhone (Safari):</b> toca el botón <b>AA</b> en la barra de dirección
                        → Ajustes del sitio web → Ubicación → <b>Permitir</b>.
                      </p>
                      <p className="text-gray-700 text-xs leading-snug">
                        <b>Android (Chrome):</b> toca el candado junto a la dirección
                        → Permisos → Ubicación → <b>Permitir</b>.
                      </p>
                      <p className="text-gray-700 text-xs leading-snug">
                        Revisa también que la <b>Ubicación del teléfono</b> esté encendida
                        (Ajustes → Privacidad → Localización).
                      </p>
                    </div>
                    <button
                      onClick={solicitarGPS}
                      disabled={gpsPidiendo}
                      className="mt-4 w-full bg-indigo-700 text-white font-bold py-3.5 rounded-xl active:scale-95 transition disabled:opacity-60"
                    >
                      {gpsPidiendo ? "Verificando…" : "Ya la activé — Reintentar"}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* ══ LANDSCAPE — MODO CONDUCCIÓN ══ */}
          {/* Rediseño solo visual: misma bandera efectiva (jerarquía existente),
              mismos trazado y sectores — cambia únicamente la presentación */}
          {enConduccion && (
            <PizarraLandscape
              trazado={trazado}
              sectores={sectores}
              bandera={banderaMostrada}
              sinContacto={sinContacto}
              sectorIncierto={sectorIncierto}
              /* Solo para el que sigue corriendo: el que ya cruzó tiene su
                 propia bandera a cuadros ocupando la pantalla entera. */
              ultimaVuelta={alguienTermino && !cuadrosPropia}
              gaps={misGaps}
              posicion={posPiloto}
              detenidos={detenidos}
              dormida={pantallaDormida}
              onDespertar={despertarPantalla}
              onSalir={() => setModoFijo(false)}
              esPersonal={flagEsPersonal}
            />
          )}

          {/* ── HEADER ── */}
          <div className="bg-indigo-700 text-white px-4 flex items-center justify-between"
            style={{ paddingTop: "max(0.75rem, env(safe-area-inset-top))", paddingBottom: "0.75rem" }}>
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-indigo-500 flex items-center justify-center font-bold text-sm text-white flex-shrink-0">
                {iniciales}
              </div>
              <div>
                <p className="text-xs text-indigo-200 leading-none">{nombreMostrar}</p>
                {eventoActivo ? (
                  <p className="text-xs text-indigo-100 leading-none mt-0.5 truncate max-w-[180px]">
                    🏁 {eventoActivo.fechaNombre}
                  </p>
                ) : (
                  <p className="text-xs text-indigo-100 leading-none mt-0.5">{vehiculoMostrar}</p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {eventoActivo && (
                <button onClick={volverAEventos}
                  className="text-xs text-indigo-200 hover:text-white transition px-2 py-1 rounded-lg hover:bg-indigo-600">
                  Cambiar
                </button>
              )}
              <span className={`text-xs px-2.5 py-1 rounded-full font-semibold ${semaforoGPS.bg} ${semaforoGPS.text}`}>
                {semaforoGPS.dot} {semaforoGPS.label}
              </span>
            </div>
          </div>

          {/* ── CONTENIDO PRINCIPAL ── */}
          <div className="flex-1 overflow-y-auto">

            {/* ── VISTA PRINCIPAL: PISTA ── */}
            {secView === "main" && (
              <div className="px-4 py-4 space-y-3">

                {/* Aviso si no está habilitado */}
                {!habilitado && (
                  <div className="bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3 flex items-center gap-3">
                    <span className="text-xl flex-shrink-0">🔒</span>
                    <div>
                      <p className="text-amber-700 text-xs font-semibold">Cuenta no habilitada para pista</p>
                      <button onClick={() => setStage("prueba")} className="text-amber-600 text-xs underline mt-0.5">
                        Completar prueba de conocimientos →
                      </button>
                    </div>
                  </div>
                )}

                {/* TRAZADO — Mapa Leaflet (solo en portrait) */}
                {!enConduccion && (
                  <LeafletPilotMap
                    trazado={trazado}
                    bandera={estadoPista.bandera}
                    sectores={sectores}
                    height={230}
                    onTap={() => setShowFullTrack(true)}
                  />
                )}

                {/* Sin contacto mientras se muestra una ADVERTENCIA: no se
                    reemplaza la advertencia, se avisa encima. Con una bandera
                    que tranquiliza, la tarjeta de abajo YA es "sin contacto". */}
                {sinContacto && banderaMostrada !== "sin_contacto" ? (
                  <div className="rounded-xl bg-gray-900 border border-amber-500 px-4 py-2.5 flex items-center gap-2">
                    <span className="text-lg">📵</span>
                    <p className="text-xs font-bold tracking-wider text-amber-400 leading-snug">
                      SIN CONTACTO · este aviso puede estar viejo
                    </p>
                  </div>
                ) : sectorIncierto ? (
                  <div className="rounded-xl bg-gray-900 border border-amber-500 px-4 py-2.5 flex items-center gap-2">
                    <span className="text-lg">📍</span>
                    <p className="text-xs font-bold tracking-wider text-amber-400 leading-snug">
                      BANDERA EN PISTA · no se puede ubicar tu sector
                    </p>
                  </div>
                ) : null}

                {/* PIZARRA DE BANDERA — panel único grande */}
                <div className={`rounded-2xl border px-5 py-5 ${flag.bg} ${flag.border} ${flag.pulse ? "animate-pulse" : ""}`}>
                  <div className="flex items-center gap-4">
                    <span className="text-5xl flex-shrink-0">{flag.emoji}</span>
                    <div>
                      <p className={`text-2xl font-black tracking-widest leading-none ${flag.color}`}>{flag.title}</p>
                      <p className={`text-sm mt-1.5 leading-snug ${flag.subColor}`}>{flag.desc}</p>
                      {flagEsPersonal && (
                        <span className={`mt-1.5 inline-block text-[10px] font-bold tracking-widest px-2.5 py-1 rounded-full bg-white/10 ${flag.color}`}>
                          DIRIGIDA A TI
                        </span>
                      )}
                      {estadoPista.sector  && <p className="text-xs text-gray-500 mt-1">Sector: {estadoPista.sector}</p>}
                      {estadoPista.mensaje && <p className="text-xs text-gray-500 mt-0.5">{estadoPista.mensaje}</p>}
                    </div>
                  </div>
                </div>

                {/* SPEED CARD — Zona Amarilla */}
                <SpeedCard
                  geocercaCoords={geocerca}
                  recintoCoords={geocercaRecinto}
                  activo={gpsPermiso === "granted"}
                  onGPSChange={(d, r, pos) => {
                    setGpsEnPista(d); setGpsEnRecinto(r);
                    if (pos) setPosPiloto({ lat: pos.lat, lng: pos.lng, dentro: d, t: Date.now() }); // Task #58
                  }}
                  onGPSError={(code) => {
                    // permiso revocado en caliente → reaparece el overlay
                    if (code === 1) { localStorage.removeItem("gps_permiso_ok"); setGpsPermiso("denied"); }
                  }}
                />

              </div>
            )}

            {/* ── VISTA PERFIL ── */}
            {secView === "perfil" && renderPerfil()}

            {/* ── VISTA SALDO ── */}

            {/* ── VISTA REGLAMENTO ── */}
            {secView === "reglamento" && renderReglamento()}

          </div>

          {/* ── BOTTOM NAVIGATION — oculto en landscape ── */}
          {renderBottomNav()}

          {/* ── BOTÓN QR FLOTANTE — oculto en landscape ── */}
          {/* Entrar al modo conducción. El pizarrón se dibuja apaisado dentro de
              la pantalla vertical, así que el piloto solo gira el teléfono y lo
              ve derecho — sin depender del giro del sistema. */}
          {!enConduccion && (
            <button
              onClick={() => setModoFijo(true)}
              title="Pantalla de conducción"
              className="fixed bottom-40 right-4 w-16 h-16 rounded-2xl z-40 flex flex-col items-center justify-center gap-1 active:scale-95 transition-transform"
              style={{ background: "#111827", boxShadow: "0 8px 32px rgba(0,0,0,0.5)" }}
            >
              <span style={{ fontSize: 22, lineHeight: 1, color: "#fff" }}>⛶</span>
              <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: 1, color: "#fff" }}>PISTA</span>
            </button>
          )}

          {!enConduccion && (
            <button
              onClick={() => habilitado ? setShowQRModal(true) : setStage("prueba")}
              className="fixed bottom-20 right-4 w-16 h-16 rounded-2xl z-40 flex flex-col items-center justify-center gap-0.5 active:scale-95 transition-transform"
              style={{
                background:  habilitado ? "white" : "#1f2937",
                boxShadow:   habilitado
                  ? "0 0 0 1px rgba(255,255,255,0.1), 0 0 24px rgba(255,255,255,0.2), 0 8px 32px rgba(0,0,0,0.6)"
                  : "0 8px 32px rgba(0,0,0,0.5)",
              }}
            >
              <QRIcon size={26} color={habilitado ? "black" : "#4b5563"} />
              <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: 1, color: habilitado ? "black" : "#4b5563" }}>QR</span>
            </button>
          )}

          {/* ── MODAL QR ── */}
          {showQRModal && (
            <div
              className="fixed inset-0 z-50 flex items-end"
              style={{ background: "rgba(0,0,0,0.8)", backdropFilter: "blur(4px)" }}
              onClick={() => setShowQRModal(false)}
            >
              <div
                className="w-full bg-gray-950 border-t border-gray-800 rounded-t-3xl px-5 pt-5 pb-10"
                style={{ maxWidth: 480, margin: "0 auto" }}
                onClick={e => e.stopPropagation()}
              >
                <div className="w-10 h-1 bg-gray-700 rounded-full mx-auto mb-5" />
                <div className="flex items-center justify-between mb-6">
                  <div>
                    <h2 className="text-white font-bold text-lg">Mi QR de acceso</h2>
                    <p className="text-gray-500 text-xs mt-0.5">{nombreMostrar} · {vehiculoMostrar}</p>
                  </div>
                  <button
                    onClick={() => setShowQRModal(false)}
                    className="w-8 h-8 rounded-full bg-gray-800 text-gray-400 flex items-center justify-center font-medium hover:bg-gray-700 transition"
                  >
                    ✕
                  </button>
                </div>
                <QRGenerator pilotoId={pilotoData?.id} />
                <p className="text-xs text-gray-700 text-center mt-5">
                  Muestra este código al director de pista para ingresar a la sesión
                </p>
              </div>
            </div>
          )}

          {/* ── MODAL TRAZADO COMPLETO ── */}
          {showFullTrack && (
            <div className="fixed inset-0 z-50 bg-gray-950 flex flex-col" style={{ maxWidth: 480, margin: "0 auto" }}>
              <div className="px-4 py-4 border-b border-gray-800 flex items-center justify-between">
                <div>
                  <h2 className="text-white font-bold">Vista completa del circuito</h2>
                  <p className="text-gray-500 text-xs mt-0.5">Trazado KML · Estado en tiempo real</p>
                </div>
                <button
                  onClick={() => setShowFullTrack(false)}
                  className="w-8 h-8 rounded-full bg-gray-800 text-gray-400 flex items-center justify-center"
                >
                  ✕
                </button>
              </div>
              <div className="flex-1 flex items-center justify-center p-4">
                <LeafletPilotMap trazado={trazado} bandera={estadoPista.bandera} sectores={sectores} height={300} />
              </div>
              <div className={`mx-4 mb-6 rounded-2xl border p-5 ${flag.bg} ${flag.border} ${flag.pulse ? "animate-pulse" : ""}`}>
                <div className="flex items-center gap-3">
                  <span className="text-4xl">{flag.emoji}</span>
                  <div>
                    <p className={`font-black text-xl tracking-widest ${flag.color}`}>{flag.title}</p>
                    <p className={`text-sm mt-0.5 ${flag.subColor}`}>{flag.desc}</p>
                    {flagEsPersonal && (
                      <span className={`mt-1.5 inline-block text-[10px] font-bold tracking-widest px-2.5 py-1 rounded-full bg-white/10 ${flag.color}`}>
                        DIRIGIDA A TI
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

        </div>
      )}

    </div>
  );
}
