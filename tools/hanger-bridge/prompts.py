"""Fixed prompts per clothing category.

Never name concrete garment parts (zipper, button, pocket, sleeve, ...): the image model paints whatever
is named, even on garments that do not have it (seen in the 2026-12-25 proof of concept).

Tested on the reference garments (2026-12-26): without the "same arm length" clause a long-sleeved shirt came
out short-sleeved and a cropped sweater long; without the "same kind of clothing" sentence a wrap skirt came out
as trousers.
"""
import hashlib

_HANGING = "hanging on a light wooden hanger with a metal hook, every part of the garment hanging straight down naturally"
_CLIPPED = "held from its top edge by a metal clip hanger, hanging straight down naturally"

_ARMS = "with the same arm length as in the reference image"

_SUBJECT = {
    "TOP": (f"top {_ARMS}", _HANGING),
    "OUTERWEAR": (f"jacket or coat {_ARMS}", _HANGING),
    "BOTTOM": ("garment", _CLIPPED),
    "DRESS": (f"dress {_ARMS}", _HANGING),
}
# only for BOTTOM, which covers both skirts and trousers
_KIND = {"BOTTOM": " It is the same kind of clothing as in the reference image: a skirt stays a skirt and trousers stay trousers."}

CATEGORIES = tuple(_SUBJECT)


def prompt_for(category: str) -> str:
    subject, how = _SUBJECT[category]
    return (
        f"Professional e-commerce product photo of this exact {subject}, {how}, against a plain warm off-white wall. "
        "Front view, centered, whole garment visible, natural drape and three-dimensional volume, soft studio light, "
        "soft shadow on the wall. Keep the garment identical to the reference image: same color, same fabric texture, "
        "same pattern, same print and lettering, same construction, length and proportions, nothing added and nothing "
        "removed. No person, no mannequin."
    ) + _KIND.get(category, "")


def prompt_key(category: str, revision: str) -> str:
    """Cache file name: changes when the prompt or the model revision changes."""
    digest = hashlib.sha256(f"{revision}\n{prompt_for(category)}".encode()).hexdigest()[:16]
    return f"{category}-{digest}.pt"
