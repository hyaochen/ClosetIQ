"""Seeds of one request: two distinct non-negative int32, or nothing for the default pair."""


def parse_seeds(value, default: list[int]) -> list[int]:
    if value is None:
        return default
    ok = (
        isinstance(value, list)
        and len(value) == 2
        and all(type(s) is int and 0 <= s <= 2**31 - 1 for s in value)  # type(): bool is not a seed
        and value[0] != value[1]
    )
    if not ok:
        raise ValueError("seeds must be 2 different integers between 0 and 2147483647")
    return value
