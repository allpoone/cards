#!/usr/bin/env python3
"""창파나이트 출몰 이벤트 — 3종 '관절(레이어) 리깅' 에셋 빌드 (2026-12-17)

정지 이미지를 위아래로 흔드는 대신, 그림을 부위별로 잘라 실제로 걷고·움찔하고·
뽐내는 모션을 만들기 위한 레이어를 뽑는다.

  · body  : 발을 뺀 몸통
  · footL / footR : 발 + 정강이 아래 — 걸음걸이용 (발목에서 수평으로 자름)
  · hat   : 왕관만 따로 (고개를 들면 같이 살짝 기울도록)
  · piece : 부러져 바닥에 떨어진 대파 토막

결과
  work/cards-live/assets/sirf-{이름}.png     (레이어, bbox 로 잘라 저장)
  work/cards-live/assets/sirf-rig.json       (레이어 위치·회전축 — 캔버스 %)
  work/cards-live/assets/sirfetchd-{종}.png  (합본 — 썸네일·정지용)
"""
import json
import os
from PIL import Image, ImageDraw
import numpy as np

HERE = os.path.dirname(__file__)
SRC = os.path.join(HERE, "..", "..", "sirfetchd")
OUT = os.path.abspath(os.path.join(HERE, "..", "assets"))
os.makedirs(OUT, exist_ok=True)
SS = 6
CANVAS_H = 1000          # 세 종 모두 높이 1000 으로 맞춘다


def load(name):
    return Image.open(os.path.join(SRC, name)).convert("RGBA")


def alpha_bbox(im):
    a = np.array(im)[:, :, 3]
    ys, xs = np.where(a > 8)
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def crop_alpha(im, pad=4):
    x0, y0, x1, y1 = alpha_bbox(im)
    x0 = max(0, x0 - pad); y0 = max(0, y0 - pad)
    x1 = min(im.width, x1 + pad); y1 = min(im.height, y1 + pad)
    return im.crop((x0, y0, x1, y1))


# ─────────────────────────────────────────────────────────────
# 왕관 (그림체에 맞춘 손그림: 두꺼운 검정 외곽선 + 금색 그라데이션)
# ─────────────────────────────────────────────────────────────
def crown_layer(w, h):
    W, H = w * SS, h * SS
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    s = SS
    base_top, base_bot = 26 * s, 40 * s
    left, right = 2 * s, (w - 2) * s
    span = right - left
    body = [
        (left, base_bot), (left, base_top),
        (left + span * 0.10, base_top - 4 * s),
        (left + span * 0.20, 9 * s),
        (left + span * 0.30, base_top - 2 * s),
        (left + span * 0.42, 2 * s),
        (left + span * 0.50, base_top - 6 * s),
        (left + span * 0.58, 2 * s),
        (left + span * 0.70, base_top - 2 * s),
        (left + span * 0.80, 9 * s),
        (left + span * 0.90, base_top - 4 * s),
        (right, base_top), (right, base_bot),
    ]
    mask = Image.new("L", (W, H), 0)
    ImageDraw.Draw(mask).polygon(body, fill=255)

    grad = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grad)
    top_c, mid_c, bot_c = (255, 236, 150), (247, 203, 78), (198, 138, 24)
    for y in range(H):
        t = y / max(1, H - 1)
        if t < 0.55:
            k = t / 0.55
            c = tuple(int(top_c[i] * (1 - k) + mid_c[i] * k) for i in range(3))
        else:
            k = (t - 0.55) / 0.45
            c = tuple(int(mid_c[i] * (1 - k) + bot_c[i] * k) for i in range(3))
        gd.line([(0, y), (W, y)], fill=c + (255,))
    img = Image.composite(grad, img, mask)
    d = ImageDraw.Draw(img)

    shade = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(shade).polygon(
        [(right - span * 0.26, 0), (right, 0), (right, H), (right - span * 0.10, H)],
        fill=(150, 96, 10, 70))
    sh_mask = Image.new("L", (W, H), 0)
    ImageDraw.Draw(sh_mask).polygon(body, fill=255)
    shade.putalpha(Image.composite(shade.split()[3], Image.new("L", (W, H), 0), sh_mask))
    img = Image.alpha_composite(img, shade)
    d = ImageDraw.Draw(img)

    d.line([(left + 2 * s, base_top + 1 * s), (right - 2 * s, base_top + 1 * s)],
           fill=(120, 74, 6, 220), width=int(1.6 * s))
    d.polygon([(left + 3 * s, base_top + 3 * s), (right - 3 * s, base_top + 3 * s),
               (right - 3 * s, base_bot - 4 * s), (left + 3 * s, base_bot - 4 * s)],
              fill=(255, 228, 132, 235))

    def gem(cx, cy, r, col, hi):
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=col, outline=(35, 25, 10, 255),
                  width=int(1.4 * s))
        d.ellipse([cx - r * 0.55, cy - r * 0.72, cx - r * 0.02, cy - r * 0.18], fill=hi)

    cy_band = (base_top + base_bot) / 2 + 1 * s
    gem(left + span * 0.5, cy_band, 5.4 * s, (214, 36, 52, 255), (255, 170, 170, 220))
    gem(left + span * 0.24, cy_band, 3.6 * s, (52, 110, 216, 255), (170, 205, 255, 220))
    gem(left + span * 0.76, cy_band, 3.6 * s, (52, 110, 216, 255), (170, 205, 255, 220))
    for tx, ty in ((0.20, 9), (0.42, 2), (0.58, 2), (0.80, 9)):
        cx, cy = left + span * tx, ty * s
        r = 3.4 * s
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(255, 240, 170, 255),
                  outline=(30, 22, 8, 255), width=int(1.4 * s))
        d.ellipse([cx - r * 0.5, cy - r * 0.5, cx + r * 0.1, cy + r * 0.1],
                  fill=(255, 255, 255, 230))
    d.line(body + [body[0]], fill=(12, 12, 14, 255), width=int(2.6 * s), joint="curve")
    return img.resize((w, h), Image.LANCZOS)


# ─────────────────────────────────────────────────────────────
# 대파 부서진 — 몸통(부러진 대파)과 '바닥에 떨어진 토막'
# ─────────────────────────────────────────────────────────────
def build_broken_layers():
    im = load("sirfetchd_shocked_clean.png")          # 909 × 1731
    a = np.array(im)
    x0, x1 = 138, 234
    pts = [(138, 598), (145, 612), (152, 604), (160, 622), (168, 604), (176, 616),
           (184, 592), (192, 606), (200, 590), (208, 610), (216, 596), (224, 614),
           (230, 602), (234, 608)]

    def line_y(x):
        for i in range(len(pts) - 1):
            if pts[i][0] <= x <= pts[i + 1][0]:
                xa, ya = pts[i]
                xb, yb = pts[i + 1]
                t = 0 if xb == xa else (x - xa) / (xb - xa)
                return ya * (1 - t) + yb * t
        return pts[-1][1]

    for x in range(x0, x1 + 1):
        a[:int(round(line_y(x))), x, 3] = 0

    im = Image.fromarray(a)
    d = ImageDraw.Draw(im)
    top = [(x, line_y(x)) for x in range(x0, x1 + 1)]
    bot = [(x, line_y(x) + 7) for x in range(x1, x0 - 1, -1)]
    d.polygon(top + bot, fill=(241, 243, 221, 255))
    d.line([(x, line_y(x) + 6) for x in range(x0 + 2, x1 - 1)], fill=(126, 164, 62, 255), width=3)
    d.line(pts, fill=(12, 12, 14, 255), width=4, joint="curve")

    # 부러진 자리에서 뾰족하게 솟은 '깨진 수정' — 상점 힛종이에 쓰는 부서진 대파와 같은 결
    shards = [
        [(176, line_y(176)), (196, line_y(196) - 2), (188, line_y(188) - 34)],
        [(196, line_y(196)), (216, line_y(216)), (206, line_y(206) - 46)],
        [(158, line_y(158)), (178, line_y(178)), (168, line_y(168) - 22)],
    ]
    for sh in shards:
        d.polygon(sh, fill=(240, 244, 226, 255), outline=(12, 12, 14, 255))
        d.line([sh[0], sh[2]], fill=(150, 176, 96, 220), width=2)
    # 톡 튄 작은 초록 조각 세 개
    for sx, sy, sc in ((252, 556, 1.0), (272, 592, 0.8), (238, 604, 0.7)):
        r = int(9 * sc)
        d.polygon([(sx, sy - r), (sx + r, sy + r // 2), (sx - r // 2, sy + r)],
                  fill=(150, 196, 84, 255), outline=(12, 12, 14, 255))

    piece = load("sirfetchd_shocked_clean.png").crop((138, 12, 234, 300))
    piece = piece.resize((int(piece.width * 0.64), int(piece.height * 0.64)), Image.LANCZOS)
    piece = piece.rotate(104, resample=Image.BICUBIC, expand=True)
    piece_canvas = Image.new("RGBA", im.size, (0, 0, 0, 0))
    piece_canvas.alpha_composite(piece, (402, 1690 - piece.height))
    return im, piece_canvas


# ─────────────────────────────────────────────────────────────
# 발 잘라 내기 — 발목(정강이)에서 수평으로 자른다.
# 발은 '위로만' 들 수 있게 해서(겹침) 정강이에 이음매가 보이지 않는다.
# ─────────────────────────────────────────────────────────────
def split_feet(img, y_cut, split_x, roi_l, roi_r, exclude=None):
    """발목 높이(y_cut) 아래에서 '정강이에 이어진 덩어리'만 각각의 발로 떼어 낸다.
       (바닥의 대파 뿌리·잎사귀 끝처럼 옆에 있는 다른 그림은 발이 아니다.)"""
    from scipy import ndimage

    a = np.array(img)
    h, w = a.shape[:2]
    below = np.zeros((h, w), dtype=bool)
    below[y_cut:, :] = True
    solid = (a[:, :, 3] > 8) & below
    lab, n = ndimage.label(solid)

    def comp_at(x_range):
        """y_cut 바로 아래 줄에서 그 x 구간에 닿는 덩어리 번호들"""
        row = lab[y_cut + 2, x_range[0]:x_range[1]]
        ids = sorted({int(v) for v in row if v > 0})
        return ids

    idsL = comp_at((0, split_x))
    idsR = comp_at((split_x, w))
    colL = np.zeros((h, w), dtype=bool); colL[:, roi_l[0]:roi_l[1]] = True
    colR = np.zeros((h, w), dtype=bool); colR[:, roi_r[0]:roi_r[1]] = True
    footL_mask = np.isin(lab, idsL) & below & colL
    footR_mask = np.isin(lab, idsR) & below & colR
    if exclude is not None:
        footL_mask &= ~exclude
        footR_mask &= ~exclude
    footBoth = footL_mask | footR_mask
    if exclude is not None:
        footBoth = footBoth | exclude

    def with_mask(keep):
        out = a.copy()
        out[~keep, 3] = 0
        return Image.fromarray(out)

    body = with_mask((a[:, :, 3] > 0) & ~footBoth)
    footL = with_mask(footL_mask)
    footR = with_mask(footR_mask)

    def ankle(m):
        cols = np.where(m[y_cut + 2, :])[0]
        return int((cols.min() + cols.max()) / 2) if len(cols) else split_x

    return body, footL, footR, y_cut, ankle(footL_mask), ankle(footR_mask)


def pack(im, canvas_w, canvas_h, name):
    """레이어를 bbox 로 잘라 저장 + 캔버스 % 위치 메타."""
    x0, y0, x1, y1 = alpha_bbox(im)
    crop = im.crop((x0, y0, x1, y1))
    path = os.path.join(OUT, "sirf-%s.png" % name)
    crop.save(path, optimize=True)
    return {
        "src": "assets/sirf-%s.png" % name,
        "left": round(x0 / canvas_w * 100, 3),
        "top": round(y0 / canvas_h * 100, 3),
        "width": round((x1 - x0) / canvas_w * 100, 3),
        "height": round((y1 - y0) / canvas_h * 100, 3),
    }, os.path.getsize(path)


def main():
    total = 0
    rig = {}

    # ── 몸통·발·왕관 (자신만만 포즈) ─────────────────────────────
    plain = load("sirfetchd_clean.png")
    pw = int(round(plain.width * CANVAS_H / plain.height))
    plain = plain.resize((pw, CANVAS_H), Image.LANCZOS)
    cw, ch = plain.size

    body, footL, footR, y_cut, axL, axR = split_feet(plain, 915, 252, (156, 252), (252, 330))

    crown_canvas = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    cl = crown_layer(140, 62).rotate(-9, resample=Image.BICUBIC, expand=True)
    crown_canvas.alpha_composite(cl, (int(258 - cl.width / 2) + 2, int(588 - cl.height * 0.82)))

    plain_layers = {}
    e, s = pack(body, cw, ch, "plain-body"); plain_layers["body"] = e; total += s
    e, s = pack(footL, cw, ch, "plain-foot-l")
    e.update({"ox": round(axL / cw * 100, 2), "oy": round(y_cut / ch * 100, 2)})
    plain_layers["footL"] = e; total += s
    e, s = pack(footR, cw, ch, "plain-foot-r")
    e.update({"ox": round(axR / cw * 100, 2), "oy": round(y_cut / ch * 100, 2)})
    plain_layers["footR"] = e; total += s
    e, s = pack(crown_canvas, cw, ch, "crown-hat")
    e.update({"ox": round(e["left"] + e["width"] / 2, 2), "oy": round(e["top"] + e["height"], 2)})
    total += s
    hat = e

    rig["plain"] = {"w": cw, "h": ch, "layers": plain_layers}
    rig["crown"] = {"w": cw, "h": ch,
                    "layers": dict(plain_layers, hat=hat)}

    # ── 대파 부서진 ──────────────────────────────────────────────
    broken_raw, _unused_piece = build_broken_layers()
    bw = int(round(broken_raw.width * CANVAS_H / broken_raw.height))
    bres = broken_raw.resize((bw, CANVAS_H), Image.LANCZOS)
    broken = bres

    # 토막은 몸통에서 빼고 따로 담는다
    bbody, bfootL, bfootR, by_cut, baxL, baxR = split_feet(
        broken, 918, 241, (156, 241), (241, 332))
    bcw, bch = broken.size
    blayers = {}
    e, s = pack(bbody, bcw, bch, "broken-body"); blayers["body"] = e; total += s
    e, s = pack(bfootL, bcw, bch, "broken-foot-l")
    e.update({"ox": round(baxL / bcw * 100, 2), "oy": round(by_cut / bch * 100, 2)})
    blayers["footL"] = e; total += s
    e, s = pack(bfootR, bcw, bch, "broken-foot-r")
    e.update({"ox": round(baxR / bcw * 100, 2), "oy": round(by_cut / bch * 100, 2)})
    blayers["footR"] = e; total += s
    rig["broken"] = {"w": bcw, "h": bch, "layers": blayers}

    with open(os.path.join(OUT, "sirf-rig.json"), "w") as f:
        json.dump(rig, f, ensure_ascii=False, indent=1)

    # ── 합본 (썸네일·정지용) ─────────────────────────────────────
    for key in ("plain", "crown", "broken"):
        meta = rig[key]
        w, h = meta["w"], meta["h"]
        canvas = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        for name, info in meta["layers"].items():
            im = Image.open(os.path.join(OUT, os.path.basename(info["src"]))).convert("RGBA")
            canvas.alpha_composite(im, (round(info["left"] / 100 * w), round(info["top"] / 100 * h)))
        canvas = crop_alpha(canvas, 4)
        canvas.save(os.path.join(OUT, "sirfetchd-%s.png" % key))
        print("합본", key, canvas.size)

    print("레이어 용량 합계 %.1f KB" % (total / 1024))
    print(json.dumps(rig, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
