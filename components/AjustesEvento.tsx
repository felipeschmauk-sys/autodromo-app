"use client";

import { FUNCIONES, type AjustesEvento } from "@/lib/ajustes";

// ── Switches de funciones del evento ──────────────────────────
//
// Para qué existe: poder apagar UNA función y correr una jornada sin ella.
// Cuando algo falla con cinco funciones encendidas, cada investigación empieza
// de cero; apagando de a una, la causa aparece sola. En el kartódromo de
// arriendo, con carreras todo el día, se puede aislar una por tanda.
//
// Todo lo que está acá se calcula en el PANEL, no en el teléfono. Por eso un
// switch surte efecto en el acto y no hay que recargar ningún teléfono.

export default function AjustesEventoPanel({
  ajustes, onCambiar, hayEvento, faltaMigracion, guardando,
}: {
  ajustes: AjustesEvento;
  onCambiar: (a: AjustesEvento) => void;
  hayEvento: boolean;
  faltaMigracion?: boolean;
  guardando?: boolean;
}) {
  const apagadas = FUNCIONES.filter(f => !ajustes[f.clave]).length;

  return (
    <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
      <div className="px-5 py-3.5 border-b border-gray-100 flex items-center gap-2">
        <span className="text-base">🎛️</span>
        <div className="min-w-0">
          <p className="text-xs font-semibold text-gray-700 uppercase tracking-wider">Funciones del evento</p>
          <p className="text-xs text-gray-400 mt-0.5">
            Apaga una función para correr una jornada sin ella y ver si el problema desaparece
          </p>
        </div>
        {apagadas > 0 && (
          <span className="ml-auto shrink-0 text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1">
            {apagadas} apagada{apagadas > 1 ? "s" : ""}
          </span>
        )}
      </div>

      {!hayEvento ? (
        <div className="p-5 text-center text-xs text-gray-400">
          Los ajustes son de cada evento. Elige un evento activo para configurarlos.
        </div>
      ) : faltaMigracion ? (
        <div className="p-5">
          <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-xs text-red-700">
            Falta correr <span className="font-mono">docs/task-ajustes-evento-migration.sql</span>.
            Mientras tanto todas las funciones quedan encendidas.
          </div>
        </div>
      ) : (
        <>
          <div className="divide-y divide-gray-100">
            {FUNCIONES.map(f => {
              const on = ajustes[f.clave];
              return (
                <div key={f.clave} className="px-5 py-4 flex items-start gap-4">
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm font-semibold ${on ? "text-gray-800" : "text-gray-400"}`}>
                      {f.nombre}
                    </p>
                    <p className="text-xs text-gray-400 mt-0.5 leading-relaxed">{f.detalle}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={f.nombre}
                    disabled={guardando}
                    onClick={() => onCambiar({ ...ajustes, [f.clave]: !on })}
                    className={`shrink-0 mt-0.5 relative w-12 h-7 rounded-full transition-colors disabled:opacity-50 ${
                      on ? "bg-emerald-500" : "bg-gray-300"
                    }`}
                  >
                    <span
                      className={`absolute top-1 w-5 h-5 bg-white rounded-full shadow transition-all ${
                        on ? "left-6" : "left-1"
                      }`}
                    />
                  </button>
                </div>
              );
            })}
          </div>
          <div className="px-5 py-3 bg-gray-50 border-t border-gray-100">
            <p className="text-xs text-gray-400 leading-relaxed">
              El cambio llega de inmediato a los teléfonos que ya están en pista: esto se calcula
              en el panel, no en el teléfono. Las banderas del director, el aviso de sin contacto
              y la bandera a cuadros no se pueden apagar.
            </p>
          </div>
        </>
      )}
    </div>
  );
}
