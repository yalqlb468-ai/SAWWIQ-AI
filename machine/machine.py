#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
sawwiq-machine: config-driven vertical promo video builder.

    python3 machine.py clients/sawwiq.json      # writes build/<slug>/ (html + jobs.json + build.sh)
    node render.js build/<slug>/jobs.json       # renders every scene to PNG (needs Chrome)
    bash build/<slug>/build.sh                  # ffmpeg: motion + transitions + audio -> out/<slug>.mp4

A new client needs a new JSON file in clients/. No code edits.
"""
import json, os, sys, shutil

ROOT = os.path.dirname(os.path.abspath(__file__))

DEFAULTS = {
    "canvas": {"w": 1080, "h": 1920, "scale": 2, "fps": 30},
    "transition": {"duration": 0.6, "types": ["fade", "smoothleft", "fade", "smoothright", "fade"]},
    "motion": {"text_in": 0.35, "text_hold": 0.5, "zoom": 0.06},
}

def deep(a, b):
    out = dict(a)
    for k, v in b.items():
        out[k] = deep(a[k], v) if isinstance(v, dict) and isinstance(a.get(k), dict) else v
    return out

def esc(s):
    return (s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

def css(cfg):
    c, f = cfg["colors"], cfg["font"]
    return """
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#000}
.stage{position:relative;width:%(cw)dpx;height:%(ch)dpx;overflow:hidden;font-family:'%(fam)s';color:#fff}
.stage.dark{background:radial-gradient(1500px 1100px at 82%% 4%%,%(g)sf2,transparent 60%%),radial-gradient(1300px 1000px at 10%% 96%%,%(g6)sf2,transparent 62%%),linear-gradient(165deg,#0b0f0d 0%%,%(ink)s 52%%,#000 100%%)}
.stage.light{background:radial-gradient(1500px 1100px at 84%% 3%%,%(g)sf2,transparent 62%%),linear-gradient(170deg,#ffffff 0%%,%(light)s 55%%,#eaf3ec 100%%);color:%(text)s}
.grid{position:absolute;inset:0;opacity:.10;background-image:linear-gradient(%(g)s4d 1px,transparent 1px),linear-gradient(90deg,%(g)s4d 1px,transparent 1px);background-size:135px 135px}
.light .grid{opacity:.13;background-image:linear-gradient(%(g6)s38 1px,transparent 1px),linear-gradient(90deg,%(g6)s38 1px,transparent 1px)}
.topbar{position:absolute;top:96px;left:96px;right:96px;display:flex;align-items:center;justify-content:space-between}
.brand{display:flex;align-items:center;gap:26px}
.brand img{width:104px;height:104px;border-radius:24px;box-shadow:0 18px 46px %(g)s47}
.brand .nm{font-weight:900;font-size:76px;letter-spacing:-1px;line-height:1}
.brand .nm span{color:%(g)s;font-weight:700;font-size:46px;margin-inline-start:10px;letter-spacing:2px}
.tagpill{display:flex;align-items:center;gap:16px;border:2px solid %(g)s73;background:%(g)s1a;border-radius:999px;padding:18px 34px;font-size:40px;font-weight:600;color:%(g6)s}
.light .tagpill{color:%(g7)s}
.tagpill i{width:16px;height:16px;border-radius:50%%;background:%(g)s;display:block}
.h{font-weight:900;letter-spacing:-2px;line-height:1.16}
.sub{font-weight:500;line-height:1.45}
.foot{position:absolute;bottom:150px;left:0;right:0;text-align:center;font-size:36px;letter-spacing:1px;direction:ltr;color:#5c7a68;font-weight:500}
.light .foot{color:#7b8b84}
.dots{position:absolute;bottom:64px;left:0;right:0;display:flex;gap:14px;justify-content:center;align-items:center}
.dots i{display:block;width:16px;height:16px;border-radius:50%%;background:rgba(120,140,130,.45)}
.dots i.on{background:%(g)s;width:56px;border-radius:9px}
.frame{border-radius:44px;background:#fff;border:2px solid #e2e9e4;box-shadow:0 60px 150px rgba(16,60,35,.18);overflow:hidden}
.frame .bar{display:flex;align-items:center;gap:12px;padding:0 34px;background:#fbfdfb;border-bottom:2px solid #eef3ef}
.frame .bar span{width:18px;height:18px;border-radius:50%%;background:#cbd8d0;display:block}
.frame .bar span:first-child{background:%(g)s}
.frame .bar b{margin-inline-start:16px;font-size:30px;color:#7b8b84;font-weight:600;direction:ltr}
.a .anim{opacity:.16;transform:translateY(58px)}
.a .anim2{opacity:.06;transform:translateY(104px)}
.a .anim3{opacity:.30;transform:translateY(30px)}
""" % {"fam": f["family"], "g": c["green"], "g6": c["green6"], "g7": c["green7"],
       "ink": c["ink"], "light": c["light"], "text": c["text"],
       "cw": cfg["canvas"]["w"] * cfg["canvas"]["scale"],
       "ch": cfg["canvas"]["h"] * cfg["canvas"]["scale"]}

def brandbar(cfg):
    b, logo = cfg["brand"], cfg["logo"]["icon"]
    return ('<div class="topbar"><div class="brand"><img src="%s">'
            '<div class="nm">%s<span>%s</span></div></div>'
            '<div class="tagpill"><i></i>%s</div></div>'
            % (logo, esc(b["name_ar"]), esc(b.get("ai", "")), esc(b.get("pill", ""))))

def dots(n, total):
    return '<div class="dots">' + ''.join('<i class="%s"></i>' % ('on' if i == n else '') for i in range(1, total + 1)) + '</div>'

def foot(cfg):
    return '<div class="foot">%s</div>' % esc(cfg["brand"].get("domain", ""))

def scene_html(cfg, sc, n, total, variant):
    c = cfg["colors"]
    kind = sc.get("kind", "shot")
    theme = sc.get("theme", "dark")
    body = []
    if kind == "hero":
        body.append('<div style="position:absolute;top:600px;left:0;right:0;text-align:center">'
                    '<img class="anim3" src="%s" style="width:520px;height:520px;filter:drop-shadow(0 40px 110px %s47)">'
                    '<div class="h anim" style="font-size:300px;margin-top:30px">%s</div>'
                    '<div class="sub anim2" style="font-size:66px;color:#9fbdac;margin-top:6px">%s</div>'
                    '<div class="anim2" style="margin-top:96px;display:inline-flex;align-items:center;gap:20px;border:2px solid %s73;background:%s1a;border-radius:999px;padding:24px 52px">'
                    '<span style="width:18px;height:18px;border-radius:50%%;background:%s;display:block"></span>'
                    '<span style="font-size:44px;font-weight:700;letter-spacing:10px;color:#d7f5e3">%s</span></div>'
                    '</div>' % (cfg["logo"]["icon"], c["green"], esc(sc["headline"]), esc(sc.get("sub", "")),
                                c["green"], c["green"], c["green"], esc(cfg["brand"].get("pill", ""))))
    elif kind == "shot":
        body.append('<div style="position:absolute;top:%dpx;left:110px;right:110px">'
                    '<div class="h anim" style="font-size:%dpx">%s</div>'
                    '<div class="sub anim2" style="font-size:64px;color:%s;margin-top:16px;max-width:1500px">%s</div></div>'
                    % (sc.get("top", 300), sc.get("h1", 150), esc(sc["headline"]),
                       "#4a5a52" if theme == "light" else "#9fbdac", esc(sc.get("sub", ""))))
        body.append('<div class="anim3 frame" style="position:absolute;top:%dpx;left:50%%;transform:translateX(-50%%);width:%dpx">'
                    '<div class="bar" style="height:%dpx"><span></span><span></span><span></span><b>%s</b></div>'
                    '<div style="height:%dpx;overflow:hidden"><img src="%s" style="width:100%%;display:block;margin-top:%dpx"></div></div>'
                    % (sc.get("frame_top", 830), sc.get("frame_w", 1880), sc.get("bar_h", 96),
                       esc(sc.get("bar_label", cfg["brand"].get("domain", ""))),
                       sc.get("frame_h", 1980), sc["shot"], sc.get("img_offset", -120)))
    elif kind in ("cards", "steps"):
        items = sc.get("items", [])
        body.append('<div style="position:absolute;top:%dpx;left:110px;right:110px;text-align:center">'
                    '<div class="h anim" style="font-size:158px">%s</div>'
                    '<div class="sub anim2" style="font-size:62px;color:#9fbdac;margin-top:10px">%s</div></div>'
                    % (sc.get("top", 690), esc(sc["headline"]), esc(sc.get("sub", ""))))
        if kind == "cards":
            cells = ''.join(
                '<div style="flex:1 1 46%%;background:%s12;border:2px solid %s4d;border-radius:34px;padding:44px 34px;'
                'display:flex;align-items:center;gap:22px"><span style="width:22px;height:22px;border-radius:6px;'
                'background:%s;display:block;flex:none"></span><span style="font-size:58px;font-weight:700">%s</span></div>'
                % (c["green"], c["green"], c["green"], esc(i)) for i in items)
            body.append('<div class="anim3" style="position:absolute;top:%dpx;left:110px;right:110px;display:flex;flex-wrap:wrap;gap:30px">%s</div>'
                        % (sc.get("items_top", 1330), cells))
        else:
            rows = ''.join(
                '<div style="display:flex;align-items:center;gap:38px;margin-bottom:46px">'
                '<span style="width:118px;height:118px;border-radius:34px;background:linear-gradient(160deg,%s,%s);display:flex;'
                'align-items:center;justify-content:center;font-size:58px;font-weight:900;color:#03150b;flex:none">%d</span>'
                '<span style="font-size:74px;font-weight:700">%s</span></div>' % (c["green"], c["green7"], i + 1, esc(t))
                for i, t in enumerate(items))
            body.append('<div class="anim3" style="position:absolute;top:%dpx;left:150px;right:150px">%s</div>'
                        % (sc.get("items_top", 1320), rows))
        body.append('<div class="anim3" style="position:absolute;top:%dpx;left:150px;right:150px;height:6px;border-radius:3px;'
                    'background:linear-gradient(90deg,%s26,%s)"></div>' % (sc.get("line_top", 2180), c["green"], c["green"]))
    elif kind == "packages":
        body.append('<div style="position:absolute;top:%dpx;left:110px;right:110px">'
                    '<div class="h anim" style="font-size:142px">%s</div>'
                    '<div class="sub anim2" style="font-size:58px;color:#4a5a52;margin-top:12px">%s</div></div>'
                    % (sc.get("top", 300), esc(sc["headline"]), esc(sc.get("sub", ""))))
        body.append('<div class="anim3 frame" style="position:absolute;top:%dpx;left:90px;right:90px;width:1980px">'
                    '<div class="bar" style="height:80px"><span></span><b>%s</b></div>'
                    '<div style="height:1240px;overflow:hidden"><img src="%s" style="width:100%%;display:block;margin-top:%dpx"></div></div>'
                    % (sc.get("frame_top", 760), esc(sc.get("bar_label", "")), sc["shot"], sc.get("img_offset", -140)))
        cards = ''.join(
            '<div style="flex:1;%s;border:3px solid;border-radius:38px;padding:48px 24px;text-align:center;box-shadow:0 40px 100px rgba(16,60,35,.12)">'
            '<div style="font-size:52px;font-weight:700;opacity:.92">%s</div>'
            '<div style="font-size:74px;font-weight:900;color:%s;margin-top:14px;direction:ltr;letter-spacing:-2px">%s</div></div>'
            % (("background:%s;border-color:%s;color:#fff" % (c["green6"], c["green6"])) if p.get("featured")
               else "background:#fff;border-color:#e2e9e4;color:#172033",
               esc(p["name"]), "#ffffff" if p.get("featured") else c["green6"], esc(p["range"]))
            for p in sc.get("packages", []))
        body.append('<div class="anim" style="position:absolute;top:%dpx;left:90px;right:90px;display:flex;gap:26px">%s</div>'
                    % (sc.get("cards_top", 2270), cards))
    elif kind == "cta":
        lines = "<br>".join(esc(x) for x in sc.get("lines", [sc.get("headline", "")]))
        body.append('<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;'
                    'padding-bottom:120px;text-align:center">'
                    '<img class="anim3" src="%s" style="width:300px;height:300px;border-radius:70px;box-shadow:0 40px 110px %s66">'
                    '<div class="h anim" style="font-size:190px;margin-top:60px;line-height:1.1">%s</div>'
                    '<div class="anim2" style="margin-top:80px;display:inline-flex;align-items:center;gap:22px;background:%s;color:#03150b;'
                    'border-radius:999px;padding:34px 62px;font-size:56px;font-weight:800;direction:ltr">%s</div>'
                    '<div class="anim2" style="font-size:48px;color:#9fbdac;margin-top:70px">%s</div>'
                    '<div class="anim2" style="font-size:40px;color:#6f8f7d;margin-top:18px">%s</div></div>'
                    % (cfg["logo"]["icon"], c["green"], lines, c["green"],
                       esc(sc.get("pill", cfg["brand"].get("domain", ""))),
                       esc(cfg["brand"].get("tagline", "")), esc(cfg["brand"].get("note", ""))))
    else:
        raise SystemExit("unknown scene kind: %s" % kind)

    cls = "stage " + theme + (" a" if variant == "a" else "")
    return ('<!doctype html><html lang="%s" dir="rtl"><head><meta charset="utf-8">'
            '<link rel="stylesheet" href="%s"><style>%s</style></head><body><div class="%s">'
            '<div class="grid"></div>%s%s%s</div></body></html>'
            % (cfg.get("lang", "ar"), cfg["font"]["faces"], css(cfg), cls,
               brandbar(cfg) if kind != "hero" else "", "".join(body), foot(cfg) + dots(n, total)))

def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    cfg = json.load(open(sys.argv[1], encoding="utf-8"))
    cfg = deep(DEFAULTS, cfg)
    slug = cfg["slug"]
    out = os.path.join(ROOT, "build", slug)
    os.makedirs(out, exist_ok=True)
    cfg["font"]["faces"] = "file://" + os.path.join(ROOT, cfg["font"]["faces"])
    cfg["logo"]["icon"] = "file://" + os.path.join(ROOT, cfg["logo"]["icon"])
    for sc in cfg["scenes"]:
        if sc.get("shot"):
            sc["shot"] = "file://" + os.path.join(ROOT, sc["shot"])

    cv, tr, mo = cfg["canvas"], cfg["transition"], cfg["motion"]
    W, H = cv["w"] * cv["scale"], cv["h"] * cv["scale"]
    jobs, total = [], len(cfg["scenes"])
    for i, sc in enumerate(cfg["scenes"], 1):
        for v in ("b", "a"):
            p = os.path.join(out, "s%d%s.html" % (i, v))
            open(p, "w", encoding="utf-8").write(scene_html(cfg, sc, i, total, v))
            jobs.append({"html": p, "w": W, "h": H,
                         "out": os.path.join(out, "s%d%s.png" % (i, v))})
    json.dump({"jobs": jobs}, open(os.path.join(out, "jobs.json"), "w"), indent=1)

    durs = [float(s["dur"]) for s in cfg["scenes"]]
    offsets, acc = [], 0.0
    for d in durs[:-1]:
        acc += d - tr["duration"]
        offsets.append(round(acc, 3))
    audio = cfg.get("audio") or {}
    afiles = [os.path.join(ROOT, a) for a in audio.get("files", [])]
    delays = audio.get("delays_ms", [])
    lines = ["#!/usr/bin/env bash", "# generated by machine.py for %s" % slug, "set -e",
             "cd \"$(dirname \"$0\")\"",
             "FF=${FF:-ffmpeg}", "mkdir -p clips",
             "DURS=(%s)" % " ".join(str(d) for d in durs),
             "for i in $(seq 1 %d); do" % total,
             "  d=${DURS[$((i-1))]}; bd=$(python3 -c \"print(round($d-%s,3))\")" % mo["text_in"],
             "  if [ $((i %% 2)) -eq 1 ]; then Z=\"min(1.0+0.00045*on,1.0+%s)\"; else Z=\"max(1.0+%s-0.00045*on,1.0)\"; fi"
             % (mo["zoom"], mo["zoom"]),
             "  $FF -y -loop 1 -framerate %d -t %s -i s${i}a.png -loop 1 -framerate %d -t $bd -i s${i}b.png \\"
             % (cv["fps"], round(mo["text_in"] + mo["text_hold"], 3), cv["fps"]),
             "   -filter_complex \"[0:v]scale=%d:%d,setsar=1[a];[1:v]scale=%d:%d,setsar=1[b];"
             "[a][b]xfade=transition=fade:duration=%s:offset=%s[x];"
             "[x]zoompan=z='$Z':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=%dx%d:fps=%d,format=yuv420p[v]\" \\"
             % (W, H, W, H, mo["text_in"], mo["text_hold"], cv["w"], cv["h"], cv["fps"]),
             "   -map \"[v]\" -c:v libx264 -crf 18 -preset veryfast clips/c$i.mp4",
             "done"]
    # concat
    ins = " ".join("-i clips/c%d.mp4" % i for i in range(1, total + 1))
    chain = ""
    prev = "[0:v]"
    for i in range(1, total):
        nxt = "[v%d]" % i
        chain += "%s[%d:v]xfade=transition=%s:duration=%s:offset=%s%s;" % (
            prev, i, tr["types"][(i - 1) % len(tr["types"])], tr["duration"], offsets[i - 1], nxt)
        prev = nxt
    chain = chain.rstrip(";")
    have_audio = bool(afiles) and len(afiles) == len(delays)
    if have_audio:
        ins += " " + " ".join('-i "%s"' % a for a in afiles)
        amix = "".join("[%d:a]adelay=%d|%d[a%d];" % (total + k, d, d, k + 1) for k, d in enumerate(delays))
        amix += "".join("[a%d]" % (k + 1) for k in range(len(afiles)))
        total_dur = round(sum(durs) - tr["duration"] * (total - 1), 3)
        amix += "amix=inputs=%d:normalize=0:duration=longest,apad=whole_dur=%s,atrim=0:%s[aout]" % (
            len(afiles), total_dur, total_dur)
        chain += ";" + amix
        maps = '-map "[%s]" -map "[aout]" -c:a aac -b:a 192k -ar 44100' % prev.strip("[]")
        dur_flag = "-t %s" % total_dur
    else:
        maps = '-map "[%s]"' % prev.strip("[]")
        dur_flag = ""
    lines.append("$FF -y %s -filter_complex \"%s\" %s -c:v libx264 -crf 19 -preset veryfast -pix_fmt yuv420p %s "
                 "-movflags +faststart ../../out/%s.mp4" % (ins, chain, maps, dur_flag, slug))
    lines.append('echo "done -> out/%s.mp4"' % slug)
    os.makedirs(os.path.join(ROOT, "out"), exist_ok=True)
    open(os.path.join(out, "build.sh"), "w").write("\n".join(lines) + "\n")
    final_dur = round(sum(durs) - tr["duration"] * (total - 1), 3)
    print("build/%s: %d scenes, %.1fs, audio=%s" % (slug, total, final_dur, "yes" if have_audio else "no"))
    print("next: node render.js build/%s/jobs.json && bash build/%s/build.sh" % (slug, slug))

if __name__ == "__main__":
    main()
