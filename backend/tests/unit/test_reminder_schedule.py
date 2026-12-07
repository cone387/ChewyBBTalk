from datetime import date, timedelta
from random import Random
from zoneinfo import ZoneInfo

from services.reminder_schedule import regular_times, followup_times, boundary


def test_random_slots_and_followup_cutoff():
    day = date(2026, 12, 7)
    zone = ZoneInfo('Asia/Shanghai')
    start, end = boundary(day, zone, 540), boundary(day, zone, 1260, end=True)
    for seed in range(40):
        slots = regular_times(start, end, 2, 4, Random(seed))
        assert 2 <= len(slots) <= 4
        assert all(start <= time < end for time in slots)
        assert all(b - a >= timedelta(minutes=30) for a, b in zip(slots, slots[1:]))
    midnight = boundary(day, zone, 1440)
    followups = followup_times(end, midnight)
    assert len(followups) == 17
    assert followups[0] == end + timedelta(minutes=10)
    assert followups[-1] == midnight - timedelta(minutes=10)
    assert not followup_times(midnight, midnight)


def test_2400_uses_first_midnight_on_fold():
    zone = ZoneInfo('America/Havana')
    assert boundary(date(2026, 10, 31), zone, 1440, end=True) == boundary(
        date(2026, 11, 1), zone, 0
    )


def test_dst_boundaries():
    zone = ZoneInfo('America/New_York')
    day = date(2026, 11, 1)
    assert boundary(day, zone, 90, end=True) - boundary(day, zone, 90) == timedelta(hours=1)
    day = date(2026, 3, 8)
    assert boundary(day, zone, 135) == boundary(day, zone, 180)
