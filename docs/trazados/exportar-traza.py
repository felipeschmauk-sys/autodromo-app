import json, os, urllib.request, urllib.parse, sys

U = os.environ["NEXT_PUBLIC_SUPABASE_URL"]; K = os.environ["NEXT_PUBLIC_SUPABASE_ANON_KEY"]
DESDE = sys.argv[1] if len(sys.argv) > 1 else "2026-12-19T20:30:00"

def pedir(desplazamiento, cuantos=1000):
    q = urllib.parse.urlencode({
        "select": "t_dispositivo,piloto_id,lat,lng,velocidad_ms,precision_m",
        "t_dispositivo": f"gte.{DESDE}",
        "order": "t_dispositivo.asc",
    })
    req = urllib.request.Request(f"{U}/rest/v1/traza_gps?{q}")
    req.add_header("apikey", K); req.add_header("Authorization", "Bearer " + K)
    req.add_header("Range-Unit", "items")
    req.add_header("Range", f"{desplazamiento}-{desplazamiento+cuantos-1}")
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode())

filas, off = [], 0
while True:
    lote = pedir(off)
    if not lote: break
    filas.extend(lote); off += len(lote)
    if len(lote) < 1000: break
print(f"{len(filas)} puntos desde {DESDE}", file=sys.stderr)
json.dump(filas, open(sys.argv[2], "w"))
