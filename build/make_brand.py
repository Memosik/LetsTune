"""Generate LetsTune brand assets from build/logo-source.png.

The source is a white glyph on a black background. We key the black out into
alpha, then render:
  - build/icon.ico   app/exe icon (purple rounded square + centered glyph)
  - build/tray.png   tray icon (same brand mark, 32 px)
  - src/renderer/src/assets/logo.png  white glyph for the in-app brand mark
"""
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).parent
ROOT = HERE.parent
SRC = HERE / "logo-source.png"
GLYPH_OUT = ROOT / "src" / "renderer" / "src" / "assets" / "logo.png"


def load_glyph() -> Image.Image:
    src = Image.open(SRC).convert("RGB")
    gray = src.convert("L")
    # black background -> alpha 0, white logo -> alpha 255
    alpha = gray.point(lambda v: 0 if v < 12 else min(255, int((v - 12) * 255 / (235 - 12))))
    glyph = Image.new("RGBA", src.size, (255, 255, 255, 0))
    glyph.putalpha(alpha)
    return glyph.crop(alpha.getbbox())


def centered(glyph: Image.Image, size: int, scale: float) -> Image.Image:
    inner = max(1, int(size * scale))
    g = glyph.copy()
    g.thumbnail((inner, inner), Image.LANCZOS)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    x = (size - g.width) // 2
    y = (size - g.height) // 2
    # Optical centering: the mark's visual mass is not symmetric (the swoosh is
    # heavier on one side), so place the alpha-weighted centroid dead centre.
    alpha = g.getchannel("A")
    w, h = alpha.size
    px = alpha.load()
    step = max(1, w // 160)
    sx = sy = sw = 0.0
    for yy in range(0, h, step):
        for xx in range(0, w, step):
            v = px[xx, yy]
            sx += xx * v
            sy += yy * v
            sw += v
    if sw:
        dx = int(round(w / 2 - sx / sw))
        dy = int(round(h / 2 - sy / sw))
        x = min(max(0, x + dx), size - g.width)
        y = min(max(0, y + dy), size - g.height)
    canvas.alpha_composite(g, (x, y))
    return canvas


def brand(size: int, glyph: Image.Image) -> Image.Image:
    grad = Image.new("RGBA", (size, size))
    draw = ImageDraw.Draw(grad)
    for y in range(size):
        t = y / max(1, size - 1)
        r = int(139 + (109 - 139) * t)
        g = int(92 + (40 - 92) * t)
        b = int(246 + (217 - 246) * t)
        draw.line([(0, y), (size, y)], fill=(r, g, b, 255))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, size - 1, size - 1), radius=max(2, int(size * 0.24)), fill=255)
    grad.putalpha(mask)
    grad.alpha_composite(centered(glyph, size, 0.6))
    return grad


def main() -> None:
    glyph = load_glyph()
    GLYPH_OUT.parent.mkdir(parents=True, exist_ok=True)
    centered(glyph, 256, 0.94).save(GLYPH_OUT)

    sizes = [16, 24, 32, 48, 64, 128, 256]
    images = [brand(s, glyph) for s in sizes]
    images[-1].save(HERE / "icon.ico", format="ICO",
                    sizes=[(s, s) for s in sizes], append_images=images[:-1])
    brand(32, glyph).save(HERE / "tray.png")
    print("brand assets written")


if __name__ == "__main__":
    main()
