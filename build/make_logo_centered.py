from pathlib import Path

from PIL import Image

from make_brand import load_glyph, centered

here = Path(__file__).parent
glyph = load_glyph()

# Centered white glyph on transparent, saved next to the other brand assets.
logo = centered(glyph, 1024, 0.9)
logo.save(here / "logo.png")
# Preview on the app's dark background.
preview = Image.new("RGBA", (1024, 1024), (11, 16, 32, 255))
preview.alpha_composite(logo)
preview.save(here / "logo-preview-dark.png")
print("centered logo written")
