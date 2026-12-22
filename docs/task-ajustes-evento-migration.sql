-- ── Ajustes por evento ────────────────────────────────────────
--
-- Un switch por función, guardado en la fecha. Nace de una necesidad concreta
-- (Felipe, 21-12-2026): si se sospecha que una función está tumbando los
-- teléfonos, hay que poder apagarla SOLA y correr una jornada sin ella, en vez
-- de adivinar entre varias cosas a la vez. En el kartódromo de arriendo, que
-- tiene carreras todo el día, eso permite aislar una causa por tanda.
--
-- Qué se puede apagar: lo que agregamos encima de lo esencial —las banderas
-- automáticas y los datos de carrera que ve el piloto—. Lo que NO aparece acá,
-- a propósito: las banderas que pone el director, el aviso de sin contacto y
-- la bandera a cuadros. Esas son la función principal de la app y no tienen
-- interruptor.
--
-- JSONB y no una columna por función: la lista va a crecer, y agregar una
-- función no debería necesitar una migración cada vez. Ausente o null = todo
-- encendido, así que los eventos que ya existen siguen comportándose igual.
ALTER TABLE fechas_evento
  ADD COLUMN IF NOT EXISTS ajustes JSONB;

COMMENT ON COLUMN fechas_evento.ajustes IS
  'Switches por función: {"amarillaAuto":bool,"azulAuto":bool,"posiciones":bool,"diferencias":bool,"autosDetenidos":bool}. Ausente = todo encendido.';
