"""A stand-in for the PC program's side of the stage 8 link (docs/PC-LINK.md): says hello with its lights, then asks
what to play and prints each answer. It draws nothing. For checking the server, and as a reference for the Windows agent.

    python tools/pc_client.py http://homeserver:8081 "Gaming PC" <light id> [<light id> ...] [--for SECONDS]
"""
import json
import sys
import time
import urllib.request


def call(base: str, path: str, body: object = None, timeout: float = 30) -> dict:
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base + path, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def hello(base: str, name: str, lights: list[str]) -> float:
    """Says hello; returns the server's clock minus ours in ms. Measured here, on a quick answer, with half the round
    trip as the way back: a "next" answer can't be used, it waits for a change"""
    sent = time.time() * 1000
    server = call(base, "/api/pc/hello", {"name": name, "lights": lights})["server_ms"]
    return server - (sent + time.time() * 1000) / 2


def run(base: str, name: str, lights: list[str], seconds: float) -> list[dict]:
    """Hello, then the long-poll loop until `seconds` have passed; returns every answer"""
    answers: list[dict] = []
    gap = hello(base, name, lights)
    state = None
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            answer = call(base, "/api/pc/next", {"name": name, "state": state})
        except urllib.error.HTTPError as e:
            if e.code == 404:   # the server restarted: say hello again
                gap = hello(base, name, lights)
                continue
            raise
        if answer["do"] == "play":
            at = (time.time() * 1000 + gap - answer["start_ms"]) / 1000
            print(f"play {answer['show_id']} (set {answer['set']}) at {at:.2f} s, clock gap {gap:+.0f} ms", flush=True)
        else:
            print("stop", flush=True)
        answers.append(answer)
        state = answer
    return answers


if __name__ == "__main__":
    args = sys.argv[1:]
    seconds = 1e18
    if "--for" in args:
        i = args.index("--for")
        seconds = float(args[i + 1])
        del args[i:i + 2]
    if len(args) < 3:
        sys.exit(__doc__)
    run(args[0].rstrip("/"), args[1], args[2:], seconds)
