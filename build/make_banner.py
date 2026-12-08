"""Generate a README banner for LetsTune (dark, with the brand mark)."""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

from make_brand import brand, load_glyph, centered

HERE = Path(__file__).parent
W, H = 1280, 360


def main() -> None:
    base = Image.new("RGBA", (W, H), (11, 16, 32, 255))

    # soft violet glow
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((W // 2 - 420, -260, W // 2 + 420, 300), fill=(139, 92, 246, 90))
    glow = glow.filter(ImageFilter.GaussianBlur(120))
    base.alpha_composite(glow)

    # subtle border
    d = ImageDraw.Draw(base)
    d.rounded_rectangle((1, 1, W - 2, H - 2), radius=28, outline=(43, 57, 88, 255), width=2)

    glyph = load_glyph()
    mark = brand(190, glyph)
    base.alpha_composite(mark, (W // 2 - 95, H // 2 - 125))

    # wordmark: draw "LetsTune" from the glyph is not possible; use a clean
    # geometric caption with the default font scaled up is ugly, so keep it
    # typographic-free: just a thin accent line and the tagline dots.
    d = ImageDraw.Draw(base)
    d.rounded_rectangle((W // 2 - 60, H // 2 + 86, W // 2 + 60, H // 2 + 90), radius=2, fill=(139, 92, 246, 255))

    base.save(HERE / "banner.png")
    preview = base.resize((640, 180), Image.LANCZOS)
    preview.save(HERE / "banner-preview.png")
    print("banner written")


if __name__ == "__main__":
    main()
