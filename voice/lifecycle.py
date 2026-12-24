"""When Scribe's natural voice (Chatterbox) is loaded and when it is let go.

Pure logic with no processes and an injectable clock, so it can be tested (tests/voice_lifecycle_test.py).
voice/service.py does the starting and stopping and asks this what to do.

    off --speak or warm--> loading --> ready --(idle_s with nothing in flight)--> off

Nothing starts it except a request to speak (or the app's warm-up hint when you press play), so
it holds no memory while Scribe is only open, and it is never restarted while idle.

The voice service itself (Kokoro and Whisper, about 0.5 GB) uses the same Lifecycle: the Scribe
server starts it when the app first asks for a voice, and it exits after
SCRIBE_VOICE_SERVICE_IDLE_MINUTES with no requests, so an idle Scribe holds only the web server.
"""
import time

IDLE_MINUTES_DEFAULT = 5
SERVICE_IDLE_MINUTES_DEFAULT = 10
MIN_FREE_MB_DEFAULT = 4500  # graphics memory Chatterbox needs (about 3.7 GB) plus room to work


class Lifecycle:
    def __init__(self, idle_s=IDLE_MINUTES_DEFAULT * 60, clock=time.monotonic):
        self.idle_s = idle_s
        self.clock = clock
        self.state = "off"  # off, loading, ready
        self.in_flight = 0
        self.last_used = None
        self.load_seconds = None
        self._load_started = None

    def touch(self):
        self.last_used = self.clock()

    def begin(self):
        """A request to speak (or warm up) has started."""
        self.in_flight += 1
        self.touch()

    def end(self):
        self.in_flight = max(0, self.in_flight - 1)
        self.touch()

    def loading(self):
        self.state = "loading"
        self._load_started = self.clock()
        self.touch()

    def ready(self):
        if self.state == "loading" and self._load_started is not None:
            self.load_seconds = round(self.clock() - self._load_started, 1)
        self.state = "ready"
        self.touch()

    def stopped(self):
        self.state = "off"
        self._load_started = None

    def idle_for(self):
        return 0.0 if self.last_used is None else self.clock() - self.last_used

    def should_unload(self):
        """Loaded, nothing being spoken, and unused for the idle time."""
        return self.state == "ready" and self.in_flight == 0 and self.last_used is not None and self.idle_for() >= self.idle_s


def idle_seconds(env):
    """SCRIBE_VOICE_IDLE_MINUTES (default 5; fractions allowed, at least 0.1)."""
    try:
        minutes = float(env.get("SCRIBE_VOICE_IDLE_MINUTES", IDLE_MINUTES_DEFAULT))
    except ValueError:
        minutes = IDLE_MINUTES_DEFAULT
    return max(6.0, minutes * 60)


def service_idle_seconds(env):
    """SCRIBE_VOICE_SERVICE_IDLE_MINUTES (default 10): how long the voice service waits with no
    requests before it exits. 0 keeps it running. Never shorter than a minute. It also waits while
    the natural voice is loaded (voice/service.py checks), so Chatterbox always unloads first."""
    try:
        minutes = float(env.get("SCRIBE_VOICE_SERVICE_IDLE_MINUTES", SERVICE_IDLE_MINUTES_DEFAULT))
    except ValueError:
        minutes = SERVICE_IDLE_MINUTES_DEFAULT
    if minutes <= 0:
        return None
    return max(60.0, minutes * 60)


def room_to_start(free_mb, need_mb=MIN_FREE_MB_DEFAULT):
    """Whether to start Chatterbox given the graphics card's free memory (None when unknown, which
    allows it). Starting it on a full card pushes another program's model (Ollama) out to system
    memory and runs both many times slower, so then the Kokoro stand-in reads instead."""
    return free_mb is None or free_mb >= need_mb
