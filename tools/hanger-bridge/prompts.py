"""Prompts: written from a description of the garment (describe.py), or fixed per category as the fallback.

The fixed ones never name concrete garment parts (zipper, button, pocket, sleeve, ...): the image model paints whatever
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

# Wording tested on 12 garments the fixed prompts got wrong (2026-12-26).
_LENGTH = {
    "cropped": "It is a cropped garment: the body is very short, wider than it is long, and the hem ends high at waist level "
    "with a lot of empty wall below it.",
    "mini_skirt": "It is a mini skirt: very short, wider than it is long, ending at the upper thigh, with a lot of empty wall below.",
    "short_shorts": "They are very short shorts: two separate short leg openings, wider than they are long, ending at the upper "
    "thigh, with a lot of empty wall below.",
}


# a short dress is not a mini skirt
_LENGTH_FOR = {"TOP": {"cropped"}, "OUTERWEAR": {"cropped"}, "DRESS": {"cropped"}, "BOTTOM": {"mini_skirt", "short_shorts"}}


def prompt_from(category: str, d: dict) -> str:
    """Prompt for one garment. `d` is what describe.parse returned."""
    how = _SUBJECT[category][1]
    notes = [_LENGTH[d["length"]] if d["length"] in _LENGTH_FOR[category] else ""]
    if d["sleeveless"]:
        notes.append("It has no sleeves.")
    if d["asymmetric"]:
        notes.append("The neckline is diagonal and asymmetric: the two shoulders look different.")
    if d["hood"]:
        notes.append("The hood is visible behind the neck.")
    if d["trouser_legs"] and d["length"] != "short_shorts":
        notes.append("The gap between the two trouser legs is visible.")
    return " ".join(
        x
        for x in (
            f"Professional e-commerce product photo of this exact {d['subject']}, {how}, against a plain warm off-white wall.",
            *notes,
            "Front view, centered, whole garment visible, natural drape and three-dimensional volume, soft studio light, "
            "soft shadow on the wall. Keep the garment identical to the reference image: same color, same fabric texture, "
            "same pattern, same print and lettering, same construction, same length and proportions, nothing added and "
            "nothing removed. No person, no mannequin.",
        )
        if x
    )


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
