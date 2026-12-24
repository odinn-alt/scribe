"""Load and unload rules for the natural voice (voice/lifecycle.py). Run by tests/voice-lifecycle.test.mjs
(npm test), or directly: python tests/voice_lifecycle_test.py. Standard library only."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "voice"))
from lifecycle import Lifecycle, idle_seconds, room_to_start, service_idle_seconds  # noqa: E402


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


class LifecycleTest(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.life = Lifecycle(idle_s=300, clock=self.clock)

    def test_starts_off_and_never_asks_to_unload_when_off(self):
        self.assertEqual(self.life.state, "off")
        self.clock.t += 10_000
        self.assertFalse(self.life.should_unload())

    def test_unloads_after_the_idle_time_with_nothing_in_flight(self):
        self.life.loading()
        self.clock.t += 12
        self.life.ready()
        self.assertEqual(self.life.load_seconds, 12)
        self.life.begin()
        self.life.end()
        self.clock.t += 299
        self.assertFalse(self.life.should_unload())
        self.clock.t += 1
        self.assertTrue(self.life.should_unload())

    def test_never_unloads_while_speaking(self):
        self.life.loading()
        self.life.ready()
        self.life.begin()
        self.clock.t += 3600
        self.assertFalse(self.life.should_unload())
        self.life.end()
        self.assertFalse(self.life.should_unload())  # end() counts as use
        self.clock.t += 300
        self.assertTrue(self.life.should_unload())

    def test_never_unloads_while_loading(self):
        self.life.loading()
        self.clock.t += 3600
        self.assertFalse(self.life.should_unload())

    def test_each_use_restarts_the_idle_clock(self):
        self.life.loading()
        self.life.ready()
        for _ in range(5):
            self.clock.t += 200
            self.life.begin()
            self.life.end()
            self.assertFalse(self.life.should_unload())

    def test_after_unloading_it_stays_off_until_asked_again(self):
        self.life.loading()
        self.life.ready()
        self.clock.t += 300
        self.assertTrue(self.life.should_unload())
        self.life.stopped()
        self.assertEqual(self.life.state, "off")
        self.clock.t += 10_000
        self.assertFalse(self.life.should_unload())

    def test_end_without_begin_does_not_go_negative(self):
        self.life.end()
        self.assertEqual(self.life.in_flight, 0)


class SettingsTest(unittest.TestCase):
    def test_idle_minutes_setting(self):
        self.assertEqual(idle_seconds({}), 300)
        self.assertEqual(idle_seconds({"SCRIBE_VOICE_IDLE_MINUTES": "10"}), 600)
        self.assertEqual(idle_seconds({"SCRIBE_VOICE_IDLE_MINUTES": "0.5"}), 30)
        self.assertEqual(idle_seconds({"SCRIBE_VOICE_IDLE_MINUTES": "0"}), 6)  # never instantly
        self.assertEqual(idle_seconds({"SCRIBE_VOICE_IDLE_MINUTES": "soon"}), 300)

    def test_voice_service_idle_setting(self):
        self.assertEqual(service_idle_seconds({}), 600)
        self.assertEqual(service_idle_seconds({"SCRIBE_VOICE_SERVICE_IDLE_MINUTES": "20"}), 1200)
        self.assertIsNone(service_idle_seconds({"SCRIBE_VOICE_SERVICE_IDLE_MINUTES": "0"}))  # keep running
        self.assertEqual(service_idle_seconds({"SCRIBE_VOICE_SERVICE_IDLE_MINUTES": "0.1"}), 60)  # at least a minute
        self.assertEqual(service_idle_seconds({"SCRIBE_VOICE_SERVICE_IDLE_MINUTES": "later"}), 600)

    def test_room_on_the_graphics_card(self):
        self.assertTrue(room_to_start(None))  # unknown: try
        self.assertTrue(room_to_start(12000))
        self.assertFalse(room_to_start(1500))
        self.assertTrue(room_to_start(5000, need_mb=4500))
        self.assertFalse(room_to_start(4000, need_mb=4500))


if __name__ == "__main__":
    unittest.main()
