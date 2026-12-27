#!/usr/bin/env python3
"""Generate data.js (window.PAWFUND_DATA = {model, pets}) so the demo also works from file:// where fetch() of
JSON is blocked. data.js is only fetched as a fallback; normal http(s) hosting never loads it.
Re-run after model.json / pets.json change.  MIT License - Copyright (c) 2026 Kaushik Srinivasan."""
import json, os
APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
m = json.load(open(os.path.join(APP, "model.json"), encoding="utf8"))
p = json.load(open(os.path.join(APP, "pets.json"), encoding="utf8"))
out = "/*! built by tools/embed.py - fallback data for file:// use. MIT License. */\nwindow.PAWFUND_DATA=" + \
      json.dumps({"model": m, "pets": p}, separators=(",", ":")) + ";\n"
open(os.path.join(APP, "data.js"), "w", encoding="utf8").write(out)
print("wrote data.js", len(out), "bytes")
