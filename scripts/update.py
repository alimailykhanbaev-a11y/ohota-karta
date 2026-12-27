#!/usr/bin/env python3
"""Собирает data/data.json: границы угодий (карта Кансонара) + госреестр «Аңшылық».

Только стандартная библиотека. Если источник недоступен или отдал подозрительные
данные, остаются прошлые данные этого источника, а в status пишется ошибка.
"""
import ast, datetime as dt, html, json, math, re, sys, time, urllib.parse, urllib.request
from email.utils import parsedate_to_datetime
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "data" / "data.json"
KANSONAR = "https://map.almaty-kansonar.kz/"
REGISTRY = "https://anshylyq.e-qazyna.kz/ru/registers/object/list"
OBLAST = "Алматинская область"
# Районы, ушедшие в область Жетісу: в реестре остались старые записи-дубли.
MOVED = {"Аксуский", "Алакольский", "Ескельдинский", "Каратальский", "Кербулакский", "Коксуский", "Панфиловский", "Саркандский"}
STATUS = {"Активный": "active", "Продан": "sold", "Удаленный": "deleted", "Черновик": "draft"}


def get(url, tries=3):
    for n in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (hunting-map updater)"})
            with urllib.request.urlopen(req, timeout=40) as r:
                return r.read().decode("utf-8", "replace"), r.headers
        except Exception:
            if n == tries - 1:
                raise
            time.sleep(3 * (n + 1))


def num(s):
    s = re.sub(r"[^\d,.]", "", str(s)).replace(",", ".")
    return float(s) if s else 0.0


def ru(v):
    """Русский текст из полей вида {"ru": ..} или {"title": {"ru": ..}}; пустые поля допустимы."""
    v = (v or {}).get("title") or v or {}
    return (v.get("ru") or "").strip()


def norm(s):
    return re.sub(r"[^а-яәіңғүұқөһ]", "", s.lower().replace("ё", "е"))


def ring_area(r):
    s = 0
    for (a, b), (c, d) in zip(r, r[1:] + r[:1]):
        s += math.radians(c - a) * (2 + math.sin(math.radians(b)) + math.sin(math.radians(d)))
    return abs(s * 6371008.8 ** 2 / 2) / 1e4


def inside(p, r):
    x, y = p
    hit = False
    for (x1, y1), (x2, y2) in zip(r, r[1:] + r[:1]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            hit = not hit
    return hit


def to_multi(geom):
    """В источнике отдельные участки записаны как «дырки». Разбираем их обратно."""
    polys = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]
    out = []
    for poly in polys:
        rings = [[[round(p[0], 6), round(p[1], 6)] for p in r] for r in poly]
        parts = [[rings[0]]]
        for r in rings[1:]:
            home = next((q for q in parts if sum(inside(p, q[0]) for p in r) > len(r) / 2), None)
            home.append(r) if home else parts.append([r])
        out += parts
    return out


def geom_area(multi):
    return sum(ring_area(p[0]) - sum(ring_area(h) for h in p[1:]) for p in multi)


def phones(raw):
    raw = raw.replace("\u200b", "").replace("\xa0", " ")
    found = []
    for m in re.finditer(r"\+?[78](?:[\s()‒–-]*\d){10}", raw):
        p = "+7" + re.sub(r"\D", "", m.group())[1:]
        if p not in found:
            found.append(p)
    return found


def kansonar():
    page, _ = get(KANSONAR)
    src = re.search(r'src="(/static/js/main[^"]+\.js)"', page).group(1)
    js, head = get(urllib.parse.urljoin(KANSONAR, src))
    blobs = []
    for m in re.finditer(r"JSON\.parse\('", js):
        s = e = m.end()
        while js[e] != "'":
            e += 2 if js[e] == "\\" else 1
        try:
            blobs.append(json.loads(ast.literal_eval("'" + js[s:e] + "'")))
        except (ValueError, SyntaxError):
            pass
    fc = next(b for b in blobs if isinstance(b, dict) and b.get("type") == "FeatureCollection")
    firms = {c["id"]: c for b in blobs if isinstance(b, list) for c in b if "company_name" in c}
    zones = []
    for f in fc["features"]:
        p = f["properties"]
        area = num(p["Площадь"])
        z = {"id": p["NN"], "name": p["Название"].strip(), "area": area, "geometry": None}
        if f["geometry"]:
            multi = to_multi(f["geometry"])
            z["geometry"] = {"type": "MultiPolygon", "coordinates": multi}
            z["mapArea"] = round(geom_area(multi))
        c = firms.get(p["NN"])
        # контакты берём, только если площадь совпала: номера в двух списках местами разъехались
        if c and area and abs(num(c["size"]) / area - 1) < 0.02:
            z.update(company=ru(c["company_name"]), district=ru(c["region"]),
                     phones=phones(c["contacts"] or ""), animals=[ru(a) for a in c["animals"] or []],
                     types=[ru(t) for t in c["types"] or []], about=ru(c["description"]))
        zones.append(z)
    if sum(1 for z in zones if z["geometry"]) < 60:
        raise ValueError(f"подозрительно мало границ: {len(zones)}")
    modified = head.get("Last-Modified")
    return zones, parsedate_to_datetime(modified).date().isoformat() if modified else None


def plain(t):
    return re.sub(r"\s*\n\s*", "\n", html.unescape(re.sub(r"<[^>]+>", "\n", t)))


def registry():
    first, _ = get(REGISTRY)
    last = max(int(x) for x in re.findall(r"list\?p=(\d+)", first))
    rows, total = {}, int(re.search(r"Всего записей\n(\d+)", plain(first)).group(1))
    with ThreadPoolExecutor(4) as pool:
        pages = [first, *pool.map(lambda n: get(f"{REGISTRY}?p={n}")[0], range(2, last + 1))]
    for page in pages:
        for tr in re.findall(r"(?s)<tr.*?</tr>", page):
            m = re.search(r"list/(\d+)/view", tr)
            if m:
                rows[m.group(1)] = plain(tr)
    if len(rows) < total * 0.95:
        raise ValueError(f"реестр прочитан не полностью: {len(rows)} из {total}")
    out = []
    for i, row in rows.items():
        if OBLAST not in row:
            continue
        t = plain(get(f"{REGISTRY}/{i}/view")[0])
        field = lambda k: (re.search(re.escape(k) + r"\n([^\n]*)", t) or [0, ""])[1].strip()
        district = field("Район:")
        if field("Область:") != OBLAST or district.split()[0] in MOVED:
            continue
        st = next((v for k, v in STATUS.items() if re.search(rf"\n{k}\n", t)), "unknown")
        out.append({"id": i, "name": field("Наименование охотничьего хозяйства (рус.):"), "district": district,
                    "area": num(field("Площадь охотничьего хозяйства, га:")), "status": st,
                    "about": field("Описание (рус.):"), "url": f"{REGISTRY}/{i}/view"})
    if not out:
        raise ValueError("в реестре не нашлось ни одного хозяйства области")
    return sorted(out, key=lambda x: x["name"]), total


def diff(old, new, today):
    log = []
    say = lambda kind, text: log.append({"date": today, "kind": kind, "text": text})
    # источник, который раньше ни разу не читался, целиком «новым» не считаем
    old = {**old, **{k: new[k] for k in ("zones", "registry") if not old.get(k)}}
    a, b = ({z["id"]: z for z in d.get("zones", [])} for d in (old, new))
    for i in b.keys() - a.keys(): say("new", f"Новое угодье на карте: {b[i]['name']}")
    for i in a.keys() - b.keys(): say("gone", f"Угодье убрали с карты: {a[i]['name']}")
    for i in a.keys() & b.keys():
        if a[i]["geometry"] != b[i]["geometry"]: say("border", f"Изменились границы: {b[i]['name']}")
        elif a[i]["area"] != b[i]["area"]: say("area", f"Изменилась площадь: {b[i]['name']}")
    a, b = ({z["id"]: z for z in d.get("registry", [])} for d in (old, new))
    for i in b.keys() - a.keys(): say("new", f"Новая запись в госреестре: {b[i]['name']}, {b[i]['area']:.0f} га")
    for i in a.keys() - b.keys(): say("gone", f"Запись исчезла из госреестра: {a[i]['name']}")
    for i in a.keys() & b.keys():
        if (a[i]["status"], a[i]["area"]) != (b[i]["status"], b[i]["area"]):
            say("area", f"Изменилась запись в госреестре: {b[i]['name']}")
    return log


def main():
    old = json.loads(OUT.read_text("utf-8")) if OUT.exists() else {}
    now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
    new = {"checked": now.isoformat(), "zones": old.get("zones", []), "registry": old.get("registry", []),
           "sources": dict(old.get("sources", {}))}
    failed = 0
    for key, fn in (("zones", kansonar), ("registry", registry)):
        src = dict(new["sources"].get(key, {}))
        try:
            rows, extra = fn()
            before = len(old.get(key, []))
            if key == "zones" and len(rows) < before * 0.8:
                raise ValueError(f"резко пропали записи: было {before}, стало {len(rows)}")
            new[key] = rows
            src = {"ok": True, "checked": now.isoformat(), "count": len(rows)}
            src["published" if key == "zones" else "total"] = extra
        except Exception as e:
            failed += 1
            src.update(ok=False, error=f"{type(e).__name__}: {e}"[:200])
            print(f"{key}: ОШИБКА {src['error']}", file=sys.stderr)
        new["sources"][key] = src
    # Сверка: в реестре то же название, но другая площадь → граница на карте могла устареть
    for z in new["zones"]:
        z.pop("conflict", None)
        for r in new["registry"]:
            if norm(r["name"]) == norm(z["name"]) and r["area"] and abs(r["area"] / z["area"] - 1) > 0.03:
                z["conflict"] = {"area": r["area"], "url": r["url"]}
    names = {norm(z["name"]) for z in new["zones"] if z["geometry"]}
    for r in new["registry"]:
        r["onMap"] = norm(r["name"]) in names
    changes = diff(old, new, now.date().isoformat()) if old else []
    new["changes"] = (changes + old.get("changes", []))[:100]
    if failed == 2 and not old:
        sys.exit("Ни один источник не ответил, данных нет")
    OUT.write_text(json.dumps(new, ensure_ascii=False, separators=(",", ":")), "utf-8")
    print(f"угодий {len(new['zones'])}, реестр {len(new['registry'])}, изменений {len(changes)}, ошибок {failed}")
    return 1 if failed == 2 else 0


if __name__ == "__main__":
    sys.exit(main())
