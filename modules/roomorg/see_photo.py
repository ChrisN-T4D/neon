#!/usr/bin/env python3
"""see_photo: send ONE photo to the local vision model on this machine and print a draft inventory as JSON.

Photos never leave this machine: the only endpoint used is the local llama-swap (default http://localhost:11400).
Usage: see_photo.py PHOTO [--hint "back-door supply pile"] [--model deep] [--selftest]
Output JSON: {"ok":true,"model":..,"seconds":..,"items":[{name,spot,kind,qty,mobility,expires,consumable,confidence,note}],"raw":..}
or {"ok":false,"error":..} (for example when the model cannot read images). Stdlib only; resizes with Pillow if it is installed.
"""
import argparse, base64, io, json, mimetypes, os, re, sys, time, urllib.request, urllib.error

BASE = os.environ.get("ROOMORG_VISION_URL", "http://localhost:11400")
PROMPT = """You are helping someone tidy a room. Look at the photo and list the distinct items you can see, grouped by where they sit.
Return ONLY a JSON array. Each element: {"name": str, "spot": str (shelf, floor, box, counter...), "kind": str (e.g. flashlight, water, food, tool, clothing),
"qty": int, "mobility": "permanent"|"semi-movable"|"movable", "expires": "YYYY-MM-DD" or null (only if a date is readable),
"consumable": bool, "confidence": "high"|"medium"|"low", "note": str (what you are unsure about, or "")}.
Mark furniture and built-ins permanent or semi-movable; everyday objects movable. Do not invent items you cannot see. If unsure, say so in note."""


def load(path, max_side=1568):
    data = open(path, "rb").read()
    mime = mimetypes.guess_type(path)[0] or "image/jpeg"
    try:
        from PIL import Image
        im = Image.open(io.BytesIO(data)); im.thumbnail((max_side, max_side))
        buf = io.BytesIO(); im.convert("RGB").save(buf, "JPEG", quality=88); data, mime = buf.getvalue(), "image/jpeg"
    except ImportError:
        if len(data) > 4_000_000:
            raise SystemExit(json.dumps({"ok": False, "error": "photo over 4 MB and Pillow is not installed to shrink it"}))
    return base64.b64encode(data).decode(), mime


def ask(b64, mime, hint, model):
    body = {"model": model, "temperature": 0.1, "max_tokens": 2500, "messages": [{"role": "user", "content": [
        {"type": "text", "text": PROMPT + (f"\nContext from the user: {hint}" if hint else "")},
        {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}}]}]}
    req = urllib.request.Request(BASE + "/v1/chat/completions", json.dumps(body).encode(), {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=420) as r:
        return json.load(r)["choices"][0]["message"]["content"]


def parse(text):
    m = re.search(r"\[.*\]", text, re.S)
    if not m:
        return None
    try:
        return json.loads(m.group(0))
    except json.JSONDecodeError:
        return None


def selftest():
    """Make a plain image with big text and check the model can read it. Proves the pipe, not the quality."""
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        return {"ok": False, "error": "selftest needs Pillow to draw a test image"}
    im = Image.new("RGB", (640, 360), "white"); d = ImageDraw.Draw(im)
    d.rectangle([40, 60, 300, 300], fill="red"); d.text((340, 150), "FLASHLIGHT x3", fill="black")
    p = "/tmp/roomorg-selftest.png"; im.save(p)
    return run(p, "synthetic test: a red box and a text label", "deep")


def run(path, hint, model):
    t = time.time()
    try:
        b64, mime = load(path)
        raw = ask(b64, mime, hint, model)
    except urllib.error.HTTPError as e:
        return {"ok": False, "error": f"HTTP {e.code}: {e.read()[:300].decode('utf8', 'replace')}"}
    except Exception as e:
        return {"ok": False, "error": f"{type(e).__name__}: {e}"}
    items = parse(raw)
    return {"ok": items is not None, "model": model, "seconds": round(time.time() - t, 1), "items": items or [], "raw": raw if items is None else None,
            **({} if items is not None else {"error": "model answered but not as a JSON list"})}


if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("photo", nargs="?"); ap.add_argument("--hint", default="")
    ap.add_argument("--model", default=os.environ.get("ROOMORG_VISION_MODEL", "deep")); ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args()
    if a.selftest: res = selftest()
    elif a.photo: res = run(a.photo, a.hint, a.model)
    else: ap.error("give a photo or --selftest")
    print(json.dumps(res, indent=2, ensure_ascii=False)); sys.exit(0 if res.get("ok") else 1)
