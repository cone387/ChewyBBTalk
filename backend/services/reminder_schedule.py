"""Resolve local windows once, then schedule in elapsed UTC minutes."""

from datetime import UTC, datetime, time, timedelta

MINUTE = timedelta(minutes=1)


def boundary(day, zone, minute, *, end=False):
    wall = datetime.combine(day, time.min) + minute * MINUTE
    while True:
        choices = [wall.replace(tzinfo=zone, fold=fold).astimezone(UTC) for fold in (0, 1)]
        valid = [value for value in choices if value.astimezone(zone).replace(tzinfo=None) == wall]
        if valid:
            return max(valid) if end and minute != 1440 else min(valid)
        wall += MINUTE


def regular_times(start, end, minimum, maximum, rng):
    length = (end - start) // MINUTE
    capacity = length // 30
    if capacity < 1:
        return []
    count = rng.randint(min(minimum, capacity), min(maximum, capacity))
    edges = [i * length // count for i in range(count + 1)]
    latest = [edge - 1 for edge in edges[1:]]
    for i in reversed(range(count - 1)):
        latest[i] = min(latest[i], latest[i + 1] - 30)
    previous = -30
    slots = []
    for i in range(count):
        previous = rng.randint(max(edges[i], previous + 30), latest[i])
        slots.append(start + previous * MINUTE)
    return slots


def followup_times(window_end, next_midnight):
    return [
        window_end + offset * MINUTE
        for offset in range(10, (next_midnight - window_end) // MINUTE, 10)
    ]
