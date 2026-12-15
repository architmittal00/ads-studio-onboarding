#!/usr/bin/env python3
"""Packs the query results in out/ into the files the app reads (out/export/), standard library only.

  manifest.json      what exists: the filters and their value counts, the category tree, the total, when it was built
  cells.json         exact people per combination of the five filters
  cube.json          exact people per category x filter combination (rows: [lvl, cat, gender, hvs, prepaid, rto, freq, n])
  sketches/sNNNN.json one per filter value / category: {n, theta, hashes}
                      hashes = base64 of the K smallest hashes (unsigned 64-bit, little endian); theta = the (K+1)th smallest
                      hash as a decimal string, or null when the sketch holds every person (n <= K)

The hash is FARM_FINGERPRINT(ID) shifted from signed to unsigned (+2^63), identical in every sketch (that is what makes
intersections possible). Nothing here is committed: out/ is git-ignored.
"""
import base64, json, os, struct, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "out")
EXP = os.path.join(OUT, "export")
K = 4096


def load(name):
    with open(os.path.join(OUT, name), "r") as f:
        return json.load(f)


def pack(row):
    n = int(row["n"])
    u = sorted(int(h) + (1 << 63) for h in row["hashes"])
    theta = None
    if n > K:
        theta = str(u[K])  # the (K+1)th smallest; the K below it are the retained sample
        u = u[:K]
    return {"n": n, "theta": theta, "hashes": base64.b64encode(struct.pack("<%dQ" % len(u), *u)).decode("ascii")}


def main():
    os.makedirs(os.path.join(EXP, "sketches"), exist_ok=True)
    flags = load("01_flag_sketches.json")
    cats = load("03_category_sketches.json")
    cells = load("02_flag_cells.json")
    cube = load("04_category_cube.json")

    sketches, index = [], {}
    for r in sorted(flags, key=lambda r: (r["dim"], r["val"])):
        sid = "s%04d" % len(sketches)
        sketches.append({"id": sid, "kind": "flag", "dim": r["dim"], "val": r["val"], "n": int(r["n"])})
        with open(os.path.join(EXP, "sketches", sid + ".json"), "w") as f:
            json.dump(pack(r), f)
    for r in sorted(cats, key=lambda r: (r["lvl"], r["cat"])):
        sid = "s%04d" % len(sketches)
        sketches.append({"id": sid, "kind": "category", "lvl": r["lvl"], "cat": r["cat"], "parent": r.get("parent"), "grandparent": r.get("grandparent"), "n": int(r["n"])})
        with open(os.path.join(EXP, "sketches", sid + ".json"), "w") as f:
            json.dump(pack(r), f)

    total = next(int(r["n"]) for r in flags if r["dim"] == "all")
    manifest = {
        "builtAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "personKey": "ID",
        "k": K,
        "total": total,
        "filters": {
            "gender": {"label": "Gender", "values": {"1": "Male", "2": "Female", "0": "Undefined"}},
            "high_value_shopper": {"label": "High value shopper", "values": {"1": "Yes", "0": "No"}},
            "prepaid_affinity": {"label": "Prepaid affinity", "values": {"1": "Yes", "0": "No"}},
            "frequent_shoppers": {"label": "Frequent shopper", "values": {"1": "Yes", "0": "No"}},
            "rto_risk": {"label": "RTO risk", "values": {"low": "Low", "med": "Medium", "high": "High"}},
        },
        "sketches": sketches,
    }
    with open(os.path.join(EXP, "manifest.json"), "w") as f:
        json.dump(manifest, f)
    with open(os.path.join(EXP, "cells.json"), "w") as f:
        json.dump([[r["gender"], str(r["high_value_shopper"]), str(r["prepaid_affinity"]), r["rto_risk"], str(r["frequent_shoppers"]), int(r["n"])] for r in cells], f)
    with open(os.path.join(EXP, "cube.json"), "w") as f:
        json.dump([[r["lvl"], r["cat"], r["gender"], str(r["high_value_shopper"]), str(r["prepaid_affinity"]), r["rto_risk"], str(r["frequent_shoppers"]), int(r["n"])] for r in cube], f)
    size = sum(os.path.getsize(os.path.join(dp, fn)) for dp, _, fns in os.walk(EXP) for fn in fns)
    print("exported %d sketches, %d cells, %d cube rows to %s (%.1f MB)" % (len(sketches), len(cells), len(cube), EXP, size / 1e6))


if __name__ == "__main__":
    sys.exit(main())
