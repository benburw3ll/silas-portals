"""The Find My helper (ADR-0084 decision 4, #1373).

Presence starts it (plugins/presence/server/apple/process.ts) and speaks JSON lines with it:
one request per line on stdin, `{"id": n, "op": ..., ...}`, and one answer per line on stdout,
`{"id": n, "ok": true, "answer": {...}}` or `{"id": n, "ok": false, "error": "<kind>"}`. The
answers' shapes and the error kinds are plugins/presence/server/apple/helper.ts's.

- stdout carries protocol lines only: anything a library prints goes to stderr, and core drops
  stderr unread. Logging is off, so nothing writes an Apple ID, a password, a code, a session, a
  key, a name or a place there on purpose either.
- The owner's own devices only (ADR-0086 decision 4): the account is asked without its family
  (`with_family=False`), so a family member's device is never listed or played. `devices` asks
  Apple to locate the devices once, when the owner looks; `playSound` plays Apple's sound on one
  of the account's own devices, by the id the list gave, and refuses any other id before Apple is
  asked to play. It never shows a message, enters lost mode or erases.
- A session is opaque text this file makes and reads: the Apple ID and the library's own state,
  never the password. The helper keeps nothing between runs: the cookie folder a library needs
  is a fresh temp folder, deleted after the request and at exit. The one exception is a sign-in
  waiting for its code (`pending`): pyicloud keeps that half-done sign-in in memory (a live
  websocket to Apple and a prover's state), so it can't be rebuilt from text. It stays in this
  process's memory for 10 minutes at most, without the password, keyed by `pending`, and
  through two refused codes: the third lets it go. A code for one it no longer holds answers
  `gone`.
- Core gives each helper a temp folder of its own and removes it after; the helper's own temp
  folders live inside it.
- With SILAS_FINDMY_OFFLINE=1 every socket is refused before a library is imported: `version`
  and `selfTest` answer without the network (the build's check). `selfTest` runs only then: it
  sends synthetic sessions through the real paths to prove an outage never reads as a refusal.
"""

from __future__ import annotations

import os
import sys

# Before anything else: stdout is the protocol's own, and a library that prints goes to stderr.
_PROTOCOL = sys.stdout
sys.stdout = sys.stderr
for _stream in (sys.stdin, _PROTOCOL, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
    except (AttributeError, ValueError):
        pass
# No keyring: nothing of the sign-in may land in Windows' credential store.
os.environ["PYTHON_KEYRING_BACKEND"] = "keyring.backends.null.Keyring"

_NETWORK_EVENTS = frozenset({
    "socket.__new__",
    "socket.connect",
    "socket.getaddrinfo",
    "socket.gethostbyname",
    "socket.gethostbyaddr",
})


def _refuse_network(event: str, _args: tuple[object, ...]) -> None:
    if event in _NETWORK_EVENTS:
        raise OSError("The network is off for the Find My helper (SILAS_FINDMY_OFFLINE).")


OFFLINE = os.environ.get("SILAS_FINDMY_OFFLINE") == "1"
if OFFLINE:
    # An audit hook can't be removed or gone around: every socket a library tries is refused.
    sys.addaudithook(_refuse_network)

import base64  # noqa: E402
import binascii  # noqa: E402
import json  # noqa: E402
import logging  # noqa: E402
import re  # noqa: E402
import secrets  # noqa: E402
import shutil  # noqa: E402
import tempfile  # noqa: E402
import time  # noqa: E402
import warnings  # noqa: E402
from collections.abc import Callable, Iterator  # noqa: E402
from contextlib import contextmanager  # noqa: E402
from dataclasses import dataclass, field  # noqa: E402
from datetime import datetime, timezone  # noqa: E402
from importlib import metadata  # noqa: E402
from pathlib import Path  # noqa: E402
from typing import Any  # noqa: E402

logging.disable(logging.CRITICAL)
warnings.simplefilter("ignore")

HELPER_VERSION = "1.1.0"

# FindMy.py 0.10.2 can't sign a new account in: its issue 286 is open and the fix (its PR 279)
# isn't released (ADR-0084 decision 10). Until a release with the fix is pinned, the items'
# sign-in answers `unsupported` before anything is sent to Apple. Everything below that uses
# FindMy.py's account is written to its documented API and has never run against Apple.
ITEMS_SIGN_IN = False

# The items' sign-in also needs Apple's own libraries for the device identity ("anisette"),
# staged by the build and pinned by hash (ADR-0084 decision 4), never fetched at run time and
# never from someone else's server. No build stages them yet, so the items answer `unsupported`.
ANISETTE_LIBS = Path(__file__).resolve().parent.parent / "anisette" / "libs.bin"

PENDING_SECONDS = 600
MAX_ITEMS = 64
MAX_DEVICES = 200


class Failure(Exception):
    """A request's failure, as the one kind core may see."""

    def __init__(self, kind: str) -> None:
        super().__init__(kind)
        self.kind = kind


def _bad() -> Failure:
    return Failure("bad-answer")


# ---------------------------------------------------------------------------------------------
# The libraries, imported on first use: a failed import answers null in `version`.

_imported: dict[str, Any] = {}


def _pyicloud() -> Any:
    if "pyicloud" not in _imported:
        import pyicloud  # noqa: PLC0415
        from pyicloud import exceptions  # noqa: PLC0415

        _imported["pyicloud"] = (pyicloud, exceptions)
    return _imported["pyicloud"]


def _findmy() -> Any:
    if "findmy" not in _imported:
        import findmy  # noqa: PLC0415

        _imported["findmy"] = findmy
    return _imported["findmy"]


def _version_of(dist: str, load: Any) -> str | None:
    try:
        load()
        return metadata.version(dist)[:40]
    except Exception:  # noqa: BLE001 - any import failure means the library isn't usable
        return None


# ---------------------------------------------------------------------------------------------
# Opaque text: a session, or a sign-in waiting for its code.


def _pack(value: dict[str, Any]) -> str:
    text = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return base64.b64encode(text.encode("ascii")).decode("ascii")


def _unpack(text: Any, kind: str) -> dict[str, Any]:
    """Opaque text back to its value. Text that isn't one of this helper's can never be used:
    it answers `apple-refused`, so core deletes it and asks for a new sign-in."""
    if not isinstance(text, str) or not 0 < len(text) <= 400_000:
        raise _bad()
    try:
        value = json.loads(base64.b64decode(text, validate=True))
    except (binascii.Error, ValueError) as err:
        raise Failure("apple-refused") from err
    if not isinstance(value, dict) or value.get("v") != 1 or value.get("kind") != kind:
        raise Failure("apple-refused")
    return value


_folders: set[str] = set()


def _folder() -> str:
    folder = tempfile.mkdtemp(prefix="silas-findmy-")
    _folders.add(folder)
    return folder


def _remove(folder: str) -> None:
    shutil.rmtree(folder, ignore_errors=True)
    _folders.discard(folder)


@dataclass
class _Pending:
    account: str
    folder: str | None
    expires: float
    state: dict[str, Any] = field(default_factory=dict)
    refused: int = 0


_pending: dict[str, _Pending] = {}

# A mistyped code can be typed again: a sign-in stays held through two refused codes, and the
# third lets it go. pyicloud's own command line gives the same three tries on one service.
CODE_TRIES = 3


def _hold(account: str, folder: str | None, **state: Any) -> str:
    ref = secrets.token_hex(16)
    _pending[ref] = _Pending(account, folder, time.monotonic() + PENDING_SECONDS, dict(state))
    return _pack({"v": 1, "kind": "pending", "account": account, "ref": ref})


def _held(text: Any, account: str) -> tuple[str, _Pending]:
    """The sign-in `pending` names, still held for its code. One this helper doesn't hold (it
    started anew, 10 minutes passed, three codes were refused, or it is the other account's)
    answers `gone`: the owner starts the sign-in again."""
    try:
        value = _unpack(text, "pending")
    except Failure as err:
        raise Failure("gone" if err.kind == "apple-refused" else err.kind) from err
    ref = value.get("ref")
    entry = _pending.get(ref) if isinstance(ref, str) else None
    if entry is None or entry.account != account or value.get("account") != account:
        raise Failure("gone")
    return ref, entry


def _let_go(ref: str) -> None:
    """Drops a held sign-in, with its cookie folder and its connection."""
    entry = _pending.pop(ref, None)
    if entry is None:
        return
    if entry.folder is not None:
        _remove(entry.folder)
    if "account" in entry.state:
        _close(entry.state["account"])


def _refused(ref: str) -> Failure:
    """A code Apple refused: counted, and the sign-in is let go on the third."""
    entry = _pending.get(ref)
    if entry is not None:
        entry.refused += 1
        if entry.refused >= CODE_TRIES:
            _let_go(ref)
    return Failure("apple-refused")


def _expire() -> None:
    now = time.monotonic()
    for ref, entry in list(_pending.items()):
        if entry.expires <= now:
            _let_go(ref)


# ---------------------------------------------------------------------------------------------
# What a failure was.


def _causes(err: BaseException) -> list[BaseException]:
    """The error and what led to it. `__context__` too: pyicloud answers an outage during a
    restore with a fresh "No password set" raised inside its `except`, and the 503 is only there."""
    chain: list[BaseException] = []
    cur: BaseException | None = err
    while cur is not None and cur not in chain:
        chain.append(cur)
        cur = cur.__cause__ or cur.__context__
    return chain


def _codes(err: BaseException) -> list[int]:
    codes: list[int] = []
    for e in _causes(err):
        for code in (getattr(e, "code", None), getattr(getattr(e, "response", None), "status_code", None)):
            if isinstance(code, int) and not isinstance(code, bool):
                codes.append(code)
    return codes


def _unreachable(err: BaseException) -> bool:
    """No answer, an outage or a limit: never a refusal, whatever the library calls it."""
    for e in _causes(err):
        # An HTTP error is an OSError too, and holds Apple's answer: its code decides, below.
        if isinstance(e, (OSError, TimeoutError)) and getattr(e, "response", None) is None:
            return True
        if type(e).__name__ in {
            "ConnectionError",
            "Timeout",
            "ReadTimeout",
            "ConnectTimeout",
            "PyiCloudConnectionException",
            "ClientConnectionError",
            "ServerTimeoutError",
            "EmptyResponseError",
        }:
            return True
    return any(code == 429 or code >= 500 for code in _codes(err))


def _phone_kind(err: Exception) -> str:
    if isinstance(err, Failure):
        return err.kind
    if _unreachable(err):
        return "apple-failed"
    try:
        _, ex = _pyicloud()
    except Exception:  # noqa: BLE001
        return "unsupported"
    if isinstance(err, ex.PyiCloudEndpointGoneException):
        return "unsupported"
    if isinstance(
        err,
        (
            ex.PyiCloudFailedLoginException,
            ex.PyiCloud2FARequiredException,
            ex.PyiCloud2SARequiredException,
            ex.PyiCloudAuthRequiredException,
            ex.PyiCloudNoStoredPasswordAvailableException,
        ),
    ):
        return "apple-refused"
    if isinstance(err, ex.PyiCloudAPIResponseException) and any(
        code in {401, 403, 421, 450} for code in _codes(err)
    ):
        return "apple-refused"
    return "apple-failed"


def _items_kind(err: Exception) -> str:
    if isinstance(err, Failure):
        return err.kind
    if _unreachable(err):
        return "apple-failed"
    try:
        fm = _findmy()
    except Exception:  # noqa: BLE001
        return "unsupported"
    if isinstance(err, (fm.InvalidCredentialsError, fm.UnauthorizedError)):
        return "apple-refused"
    # A stored session without a password can't log in again by itself: sign in anew.
    if isinstance(err, ValueError) and "password" in str(err):
        return "apple-refused"
    return "apple-failed"


# ---------------------------------------------------------------------------------------------
# Small checks on what core sent.


def _text(req: dict[str, Any], key: str, low: int, high: int) -> str:
    value = req.get(key)
    if not isinstance(value, str) or not low <= len(value) <= high:
        raise _bad()
    return value


def _account(req: dict[str, Any]) -> str:
    value = req.get("account")
    if value not in ("phone", "items"):
        raise _bad()
    return str(value)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _when(value: Any) -> datetime:
    if not isinstance(value, str):
        raise _bad()
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as err:
        raise _bad() from err
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _location(lat: Any, lon: Any, accuracy: Any, at: datetime | None) -> dict[str, Any] | None:
    """A raw reading in the answer's shape, or None when any part of it doesn't hold."""
    numbers = (int, float)
    if at is None or not isinstance(lat, numbers) or not isinstance(lon, numbers):
        return None
    if isinstance(lat, bool) or isinstance(lon, bool):
        return None
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return None
    acc = accuracy if isinstance(accuracy, numbers) and not isinstance(accuracy, bool) else None
    if acc is not None and not 0 <= acc <= 1_000_000:
        acc = None
    return {"lat": float(lat), "lon": float(lon), "accuracyM": acc, "at": _iso(at)}


# ---------------------------------------------------------------------------------------------
# The phone account: Find Devices, through pyicloud.


def _stem(apple_id: str) -> str:
    """pyicloud names its files after the Apple ID's word characters (session.py)."""
    return "".join(c for c in apple_id if re.match(r"\w", c))


def _phone_session(apple_id: str, folder: str) -> str:
    """The session as text: the library's two files under neutral names. Sorted, so the same
    state is the same text."""
    base = Path(folder) / _stem(apple_id)
    try:
        data = json.loads(base.with_suffix(".session").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    try:
        lines = base.with_suffix(".cookiejar").read_text(encoding="utf-8").splitlines()
    except OSError:
        lines = []
    head = [line for line in lines[:1] if line.startswith("#")]
    cookies = "\n".join(head + sorted(line for line in lines[len(head) :] if line.strip()))
    return _pack({"v": 1, "kind": "phone", "appleId": apple_id, "data": data, "cookies": cookies})


def _phone_service(apple_id: str, password: str | None, folder: str) -> Any:
    pyicloud, _ = _pyicloud()
    return pyicloud.PyiCloudService(
        apple_id,
        password,
        cookie_directory=folder,
        # The account's own devices only: Find My is asked with `fmly` off (ADR-0086 decision 4).
        with_family=False,
        # No background refresh, and no automatic one that asks a device to locate itself: the
        # list asks once, itself (phone_devices).
        refresh_interval=None,
        locate=False,
        authenticate=False,
    )


def phone_sign_in(apple_id: str, password: str) -> dict[str, Any]:
    folder = _folder()
    held = False
    try:
        api = _phone_service(apple_id, password, folder)
        api.authenticate()
        if api.requires_2fa:
            method = api.two_factor_delivery_method
            if method == "security_key":
                raise Failure("unsupported")
            api._password_raw = None  # noqa: SLF001 - the code step never needs it again
            pending = _hold("phone", folder, api=api, apple_id=apple_id)
            held = True
            return {
                "status": "code_needed",
                "pending": pending,
                "sentTo": "sms" if method == "sms" else "device",
            }
        if api.requires_2sa or not api.is_trusted_session:
            raise Failure("unsupported")
        return {"status": "signed_in", "session": _phone_session(apple_id, folder)}
    finally:
        if not held:
            _remove(folder)


def phone_submit_code(pending: Any, code: str) -> dict[str, Any]:
    """The code for a held sign-in. A refused code keeps it for another try (three in all); an
    outage says nothing about the code and keeps it as it was. pyicloud 2026.11.2 takes a second
    `validate_2fa_code` on the same service: a refused SMS code is sent the same way again, and a
    refused trusted-device code closes the bridge, so the next goes to Apple's trusted-device
    code check, as pyicloud's own command line does for its three tries."""
    ref, entry = _held(pending, "phone")
    api = entry.state["api"]
    try:
        accepted = api.validate_2fa_code(code)
    except Exception as err:
        if _phone_kind(err) == "apple-refused":
            raise _refused(ref) from err
        raise
    if not accepted:
        raise _refused(ref)
    # Apple took the code: the half-done sign-in is spent, whatever comes next.
    _pending.pop(ref, None)
    try:
        if not api.is_trusted_session:
            api.trust_session()
        if not api.is_trusted_session:
            # The code was good but Apple won't trust the session: only a new sign-in helps.
            raise Failure("gone")
        assert entry.folder is not None
        return {"session": _phone_session(entry.state["apple_id"], entry.folder)}
    finally:
        if entry.folder is not None:
            _remove(entry.folder)


def _plain_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


# Apple's battery words: plugged in (charging, or full on the charger), or not.
_PLUGGED_IN = frozenset({"Charging", "Charged"})


def _device(raw: Any) -> dict[str, Any] | None:
    """One of the account's own devices in the answer's shape, from pyicloud's raw content."""
    if not isinstance(raw, dict):
        return None
    device_id = raw.get("id")
    if not isinstance(device_id, str) or not device_id:
        return None
    name = raw.get("name")
    kind = raw.get("deviceDisplayName")
    status = raw.get("batteryStatus")
    level = raw.get("batteryLevel")
    # The library gives 0 to 1; Apple says "Unknown" (with a level of 0) when it has none.
    battery = None
    if _plain_number(level) and 0 <= level <= 1 and status != "Unknown":
        battery = min(100, max(0, round(level * 100)))
    charging = True if status in _PLUGGED_IN else False if status == "NotCharging" else None
    features = raw.get("features") if isinstance(raw.get("features"), dict) else {}
    location = None
    loc = raw.get("location")
    if isinstance(loc, dict):
        stamp = loc.get("timeStamp")
        at = None
        if _plain_number(stamp) and stamp > 0:
            try:
                at = datetime.fromtimestamp(stamp / 1000, tz=timezone.utc)
            except (OverflowError, OSError, ValueError):
                at = None
        location = _location(loc.get("latitude"), loc.get("longitude"), None, at)
    return {
        "id": device_id[:200],
        "name": name[:1000] if isinstance(name, str) else "",
        "kind": kind[:1000] if isinstance(kind, str) else "",
        "battery": battery,
        "charging": charging,
        "locatedAt": location["at"] if location is not None else None,
        "lat": location["lat"] if location is not None else None,
        "lon": location["lon"] if location is not None else None,
        "canSound": features.get("SND") is True,
    }


@contextmanager
def _restored(session: Any) -> Iterator[tuple[Any, Callable[[], str]]]:
    """The phone's service from its session, authenticated, and how to read the session back
    once Apple has answered. A session Apple won't trust answers `apple-refused`; one this helper
    didn't make never reaches Apple. The cookie folder goes when the request ends."""
    state = _unpack(session, "phone")
    apple_id = state.get("appleId")
    data = state.get("data")
    cookies = state.get("cookies")
    if not isinstance(apple_id, str) or not isinstance(data, dict) or not isinstance(cookies, str):
        raise Failure("apple-refused")
    _pyicloud()
    folder = _folder()
    try:
        base = Path(folder) / _stem(apple_id)
        base.with_suffix(".session").write_text(json.dumps(data), encoding="utf-8")
        if cookies:
            base.with_suffix(".cookiejar").write_text(cookies + "\n", encoding="utf-8")
        api = _phone_service(apple_id, None, folder)
        api.authenticate()
        if api.requires_2fa or api.requires_2sa or not api.is_trusted_session:
            raise Failure("apple-refused")
        yield api, lambda: _phone_session(apple_id, folder)
    finally:
        _remove(folder)


def _own_devices(api: Any) -> Any | None:
    """Find My's device manager for the account's own devices; None when it has none."""
    _, ex = _pyicloud()
    try:
        manager = api.devices
    except ex.PyiCloudNoDevicesException:
        return None
    # Built without a monitor, it answers from its fetches: reading a device never refreshes.
    if not manager.is_alive:
        raise Failure("unsupported")
    return manager


def _listed(manager: Any) -> list[dict[str, Any]]:
    devices: list[dict[str, Any]] = []
    for device in list(manager.devices.values())[:MAX_DEVICES]:
        shaped = _device(getattr(device, "_content", None))
        if shaped is not None:
            devices.append(shaped)
    return devices


def read_devices(api: Any) -> list[dict[str, Any]]:
    """The account's own devices, after asking Apple to locate them once."""
    _, ex = _pyicloud()
    manager = _own_devices(api)
    if manager is None:
        return []
    try:
        # The one ask to locate: Apple answers what it has now, and the devices report in.
        manager.refresh(locate=True)
    except ex.PyiCloudNoDevicesException:
        return []
    return _listed(manager)


def sound(api: Any, device_id: str) -> None:
    """Apple's sound on the account's own device by the id the list gave. Any other id is
    refused before Apple is asked to play anything."""
    manager = _own_devices(api)
    found = None
    if manager is not None:
        for device in list(manager.devices.values())[:MAX_DEVICES]:
            content = getattr(device, "_content", None)
            raw_id = content.get("id") if isinstance(content, dict) else None
            if isinstance(raw_id, str) and raw_id and raw_id[:200] == device_id:
                found = device
                break
    if found is None:
        raise _bad()
    if found.sound_available is not True:
        raise Failure("unsupported")
    found.play_sound()


def phone_devices(session: Any) -> dict[str, Any]:
    with _restored(session) as (api, saved):
        devices = read_devices(api)
        return {"session": saved(), "devices": devices}


def phone_play_sound(session: Any, device_id: Any) -> dict[str, Any]:
    if not isinstance(device_id, str) or not 1 <= len(device_id) <= 200:
        raise _bad()
    with _restored(session) as (api, saved):
        sound(api, device_id)
        return {"session": saved()}


def phone_touch(session: Any) -> dict[str, Any]:
    """Restores the session with Apple and answers it refreshed: no device is read."""
    with _restored(session) as (_api, saved):
        return {"session": saved()}


# ---------------------------------------------------------------------------------------------
# The items account: the Find My network, through FindMy.py. Never run against Apple yet.


def _anisette() -> Any:
    if not ITEMS_SIGN_IN or not ANISETTE_LIBS.is_file():
        raise Failure("unsupported")
    return _findmy().LocalAnisetteProvider(libs_path=ANISETTE_LIBS)


def _items_session(account: Any) -> str:
    state = account.to_json()
    state["account"]["password"] = None  # never kept: the session is the tokens alone
    return _pack({"v": 1, "kind": "items", "state": state})


def _close(account: Any) -> None:
    try:
        account._evt_loop.run_until_complete(account.close())  # noqa: SLF001
    except Exception:  # noqa: BLE001 - closing is best effort
        pass


def items_sign_in(apple_id: str, password: str) -> dict[str, Any]:
    fm = _findmy()
    account = fm.AppleAccount(_anisette())
    state = account.login(apple_id, password)
    if state == fm.LoginState.REQUIRE_2FA:
        methods = account.get_2fa_methods()
        device = [m for m in methods if isinstance(m, fm.SyncTrustedDeviceSecondFactor)]
        sms = [m for m in methods if isinstance(m, fm.SyncSmsSecondFactor)]
        method = (device or sms or [None])[0]
        if method is None:
            _close(account)
            raise Failure("unsupported")
        method.request()
        # FindMy.py logs in again with the password after the code: it stays for this sign-in.
        pending = _hold("items", None, account=account, method=method)
        return {"status": "code_needed", "pending": pending, "sentTo": "device" if device else "sms"}
    try:
        if state != fm.LoginState.LOGGED_IN:
            raise Failure("apple-refused")
        return {"status": "signed_in", "session": _items_session(account)}
    finally:
        _close(account)


def items_submit_code(pending: Any, code: str) -> dict[str, Any]:
    """The same three tries as the phone's. Never run against Apple: the items answer
    `unsupported` before this while ITEMS_SIGN_IN is off."""
    ref, entry = _held(pending, "items")
    fm = _findmy()
    try:
        state = entry.state["method"].submit(code)
    except Exception as err:
        if _items_kind(err) == "apple-refused":
            raise _refused(ref) from err
        raise
    if state != fm.LoginState.LOGGED_IN:
        raise _refused(ref)
    try:
        return {"session": _items_session(entry.state["account"])}
    finally:
        _let_go(ref)


def _b64(value: Any, low: int, high: int) -> bytes:
    if not isinstance(value, str):
        raise _bad()
    try:
        raw = base64.b64decode(value, validate=True)
    except binascii.Error as err:
        raise _bad() from err
    if not low <= len(raw) <= high:
        raise _bad()
    return raw


def accessory_from_key(key: Any) -> Any:
    """One item's FindMyAccessory from its key material (contract.ts's ItemKey)."""
    if not isinstance(key, dict):
        raise _bad()
    aligned_at = key.get("alignedAt")
    aligned_index = key.get("alignedIndex")
    return _findmy().FindMyAccessory(
        master_key=_b64(key.get("privateKey"), 28, 28),
        skn=_b64(key.get("sharedSecret"), 16, 64),
        sks=_b64(key.get("secondarySharedSecret"), 16, 64),
        paired_at=_when(key.get("pairedAt")),
        name=None,
        model=key.get("model") if isinstance(key.get("model"), str) else None,
        identifier=key.get("identifier") if isinstance(key.get("identifier"), str) else None,
        alignment_date=_when(aligned_at) if aligned_at is not None else None,
        alignment_index=aligned_index if isinstance(aligned_index, int) else None,
    )


def _aligned(accessory: Any, key: dict[str, Any]) -> dict[str, Any] | None:
    """Where the item's key index stands now, when the fetch moved it; None otherwise."""
    state = accessory.to_json()
    date, index = state.get("alignment_date"), state.get("alignment_index")
    if not isinstance(date, str) or not isinstance(index, int) or not 0 <= index <= 10_000_000:
        return None
    at = _iso(datetime.fromisoformat(date))
    if index == key.get("alignedIndex") and at == key.get("alignedAt"):
        return None
    return {"at": at, "index": index}


def item_reports(session: Any, items: Any) -> dict[str, Any]:
    if not isinstance(items, list) or len(items) > MAX_ITEMS:
        raise _bad()
    state = _unpack(session, "items").get("state")
    if not isinstance(state, dict):
        raise Failure("apple-refused")
    fm = _findmy()
    _anisette()  # `unsupported` while the items are off or Apple's libraries aren't staged
    account = fm.AppleAccount.from_json(state, anisette_libs_path=ANISETTE_LIBS)
    try:
        reports: list[dict[str, Any]] = []
        # One item at a time, never concurrently: the account that polls is the one Apple may lock.
        for item in items:
            if not isinstance(item, dict):
                raise _bad()
            item_id = item.get("id")
            if not isinstance(item_id, str) or not 1 <= len(item_id) <= 64:
                raise _bad()
            key = item.get("key")
            try:
                accessory = accessory_from_key(key)
            except (ValueError, TypeError):
                # A key FindMy.py can't use (a shared secret of another length) has no report.
                reports.append({"id": item_id, "report": None, "aligned": None})
                continue
            report = account.fetch_location(accessory)
            location = None
            if report is not None:
                location = _location(
                    report.latitude, report.longitude, report.horizontal_accuracy, report.timestamp
                )
            reports.append({"id": item_id, "report": location, "aligned": _aligned(accessory, key)})
        return {"session": _items_session(account), "reports": reports}
    finally:
        _close(account)


# ---------------------------------------------------------------------------------------------
# version and selfTest: what the helper is made of, offline.


def version() -> dict[str, Any]:
    return {
        "helper": HELPER_VERSION,
        "python": ".".join(str(part) for part in sys.version_info[:3]),
        "pyicloud": _version_of("pyicloud", _pyicloud),
        "findmy": _version_of("FindMy", _findmy),
        "canSignIn": {"phone": True, "items": ITEMS_SIGN_IN},
    }


def _kinds_hold() -> bool:
    """Whether the pinned pyicloud's own exceptions still read as the right kinds. A wrong
    `apple-refused` deletes the owner's session, so every build asks this of the pin it stages."""
    import requests

    _, ex = _pyicloud()

    def raised(status: int | None, restore: bool) -> Exception:
        try:
            try:
                try:
                    if status is None:
                        raise requests.ConnectionError("no network")
                    response = requests.Response()
                    response.status_code = status
                    raise requests.HTTPError(str(status), response=response)
                except requests.HTTPError as err:
                    raise ex.PyiCloudAPIResponseException("synthetic", code=status) from err
            except Exception as error:  # noqa: BLE001
                if not restore:
                    raise
                try:
                    raise ex.PyiCloudFailedLoginException("synthetic", error) from error
                except ex.PyiCloudFailedLoginException:
                    # What a restore with no password ends in: the first failure is the context.
                    raise ex.PyiCloudFailedLoginException("No password set")
        except Exception as final:  # noqa: BLE001
            return final

    cases = [
        (raised(503, True), "apple-failed"),
        (raised(429, True), "apple-failed"),
        (raised(None, True), "apple-failed"),
        (raised(401, True), "apple-refused"),
        (raised(421, True), "apple-refused"),
        (raised(401, False), "apple-refused"),
        (raised(500, False), "apple-failed"),
        (ex.PyiCloudFailedLoginException("No password set"), "apple-refused"),
    ]
    return all(_phone_kind(err) == want for err, want in cases)


def _codes_hold() -> bool:
    """Whether a mistyped code can be typed again, offline, with a stub in place of Apple: two
    refused codes keep the sign-in, an outage between them counts for nothing, the third refused
    code lets it go and the next answers `gone`, as does a sign-in this helper never held."""

    class Stub:
        def __init__(self) -> None:
            self.calls = 0

        def validate_2fa_code(self, _code: str) -> bool:
            self.calls += 1
            if self.calls == 2:
                raise ConnectionError("synthetic outage")
            return False

    def submit(text: str) -> Any:
        req = {"id": 1, "op": "submitCode", "account": "phone", "pending": text, "code": "000000"}
        return answer(json.dumps(req)).get("error")

    stub = Stub()
    pending = _hold("phone", None, api=stub, apple_id="synthetic")
    kinds = [submit(pending) for _ in range(5)]
    never = _pack({"v": 1, "kind": "pending", "account": "phone", "ref": "0" * 32})
    return (
        kinds == ["apple-refused", "apple-failed", "apple-refused", "apple-refused", "gone"]
        and stub.calls == 4
        and all(entry.state.get("api") is not stub for entry in _pending.values())
        and submit(never) == "gone"
        and submit("not-a-pending!") == "gone"
    )


def _synthetic_session() -> str:
    """A phone session in this helper's shape that holds no real token."""
    cookie = (
        'Set-Cookie3: X-APPLE-WEBAUTH-TOKEN="synthetic"; path="/"; domain=".icloud.com"; '
        "path_spec; domain_dot; secure; discard; version=0"
    )
    return _pack({
        "v": 1,
        "kind": "phone",
        "appleId": "synthetic@example.invalid",
        "data": {"session_token": "synthetic", "trust_token": "synthetic"},
        "cookies": "#LWP-Cookies-2.0\n" + cookie,
    })


def _outage_holds() -> bool:
    """With the network off, every phone request that holds a session reads as an outage, never
    as Apple's refusal: a wrong `apple-refused` deletes the owner's session. Run through `answer`,
    the real path, with a synthetic session."""
    session = _synthetic_session()
    asks = [
        {"op": "devices", "session": session},
        {"op": "playSound", "session": session, "deviceId": "synthetic-device"},
        {"op": "touch", "session": session},
    ]
    kinds = [answer(json.dumps({"id": 1, **ask})).get("error") for ask in asks]
    return kinds == ["apple-failed"] * len(asks)


def _own_devices_hold() -> bool:
    """The list and the sound against a stub in place of Apple: Find My is asked without the
    family and to locate once, a family member's device never reaches the list, each device comes
    out in the answer's shape, and Play sound refuses an id outside the account's own list (and a
    device that can't play one) before anything is posted."""

    class Reply:
        def __init__(self, body: dict[str, Any]) -> None:
            self._body = body

        def json(self) -> dict[str, Any]:
            return self._body

    own = [
        {
            "id": "device-a",
            "name": "Device A",
            "deviceDisplayName": "Phone",
            "batteryLevel": 0.5,
            "batteryStatus": "Charging",
            "features": {"SND": True, "LOC": True},
            "location": {"latitude": 0.0, "longitude": 0.0, "timeStamp": 1_767_225_600_000},
        },
        {
            "id": "device-b",
            "name": "Device B",
            "batteryLevel": 0,
            "batteryStatus": "Unknown",
            "features": {"SND": False},
            "location": None,
        },
    ]
    family = {"id": "device-f", "name": "Device F", "features": {"SND": True}}

    class Apple:
        """Answers Find My as Apple would: a family member's device only when asked for one."""

        def __init__(self) -> None:
            self.sent: list[tuple[str, Any]] = []

        def post(self, url: Any = None, params: Any = None, json: Any = None, **_: Any) -> Reply:
            name = str(url).rsplit("/", 1)[-1]
            self.sent.append((name, json))
            if name == "playSound":
                return Reply({})
            context = json.get("clientContext", {}) if isinstance(json, dict) else {}
            content = [dict(d) for d in own] + ([dict(family)] if context.get("fmly") else [])
            return Reply({"serverContext": {"synthetic": True}, "content": content})

    folder = _folder()
    try:
        apple = Apple()
        api = _phone_service("synthetic@example.invalid", None, folder)
        api._session = apple  # noqa: SLF001 - the stub stands in for Apple
        api._webservices = {"findme": {"url": "https://findme.example.invalid"}}  # noqa: SLF001
        listed = read_devices(api)
        asks = [(name, body.get("clientContext", {})) for name, body in apple.sent]
        refused: list[str] = []
        for device_id in ("device-f", "device-b"):
            try:
                sound(api, device_id)
            except Failure as err:
                refused.append(err.kind)
        sound(api, "device-a")
        played = [body.get("device") for name, body in apple.sent if name == "playSound"]
    finally:
        _remove(folder)
    return (
        [name for name, _ in asks] == ["initClient", "refreshClient"]
        and all(context.get("fmly") is False for _, context in asks)
        and [context.get("shouldLocate") for _, context in asks] == [None, True]
        and listed
        == [
            {
                "id": "device-a",
                "name": "Device A",
                "kind": "Phone",
                "battery": 50,
                "charging": True,
                "locatedAt": "2026-01-01T00:00:00.000Z",
                "lat": 0.0,
                "lon": 0.0,
                "canSound": True,
            },
            {
                "id": "device-b",
                "name": "Device B",
                "kind": "",
                "battery": None,
                "charging": None,
                "locatedAt": None,
                "lat": None,
                "lon": None,
                "canSound": False,
            },
        ]
        and refused == ["bad-answer", "unsupported"]
        and played == ["device-a"]
    )


def self_test() -> dict[str, Any]:
    """Proves both libraries load, the phone's error kinds hold, a mistyped code can be typed
    again, an outage on every phone request reads as one, the list and the sound keep to the
    account's own devices, and the items' key path works, with synthetic material only. Only with
    the network off: it sends synthetic sessions down the real paths."""
    if not OFFLINE:
        raise Failure("unsupported")
    _pyicloud()
    if not _kinds_hold() or not _codes_hold():
        raise Failure("unsupported")
    if not _outage_holds() or not _own_devices_hold():
        raise Failure("unsupported")
    key = {
        "privateKey": base64.b64encode(bytes(range(1, 29))).decode("ascii"),
        "sharedSecret": base64.b64encode(bytes([2]) * 32).decode("ascii"),
        "secondarySharedSecret": base64.b64encode(bytes([3]) * 32).decode("ascii"),
        "pairedAt": "2026-01-01T00:00:00.000Z",
        "identifier": "00000000-0000-4000-8000-000000000001",
        "model": None,
        "alignedAt": None,
        "alignedIndex": None,
    }
    accessory = accessory_from_key(key)
    derived = accessory.keys_at(1)
    if len(derived) != 3 or not all(len(k.hashed_adv_key_bytes) == 32 for k in derived):
        raise Failure("unsupported")
    return {"pyicloud": True, "findmy": True, "keysDerived": len(derived)}


# ---------------------------------------------------------------------------------------------
# The loop.


def handle(req: dict[str, Any]) -> dict[str, Any]:
    op = req.get("op")
    if op == "version":
        return version()
    if op == "selfTest":
        return self_test()
    if op == "signIn":
        account = _account(req)
        apple_id = _text(req, "appleId", 3, 200)
        password = _text(req, "password", 1, 200)
        if account == "items":
            if not ITEMS_SIGN_IN:
                raise Failure("unsupported")
            return items_sign_in(apple_id, password)
        return phone_sign_in(apple_id, password)
    if op == "submitCode":
        account = _account(req)
        code = _text(req, "code", 6, 6)
        if not code.isascii() or not code.isdigit():
            raise _bad()
        if account == "items":
            if not ITEMS_SIGN_IN:
                raise Failure("unsupported")
            return items_submit_code(req.get("pending"), code)
        return phone_submit_code(req.get("pending"), code)
    if op == "devices":
        return phone_devices(req.get("session"))
    if op == "playSound":
        return phone_play_sound(req.get("session"), req.get("deviceId"))
    if op == "touch":
        return phone_touch(req.get("session"))
    if op == "itemReports":
        return item_reports(req.get("session"), req.get("items"))
    raise _bad()


def answer(line: str) -> dict[str, Any]:
    try:
        req = json.loads(line)
    except ValueError:
        return {"id": None, "ok": False, "error": "bad-answer"}
    if not isinstance(req, dict) or not isinstance(req.get("id"), int):
        return {"id": None, "ok": False, "error": "bad-answer"}
    _expire()
    try:
        return {"id": req["id"], "ok": True, "answer": handle(req)}
    except Exception as err:  # noqa: BLE001 - every failure answers its kind, and nothing else
        items = req.get("op") == "itemReports" or req.get("account") == "items"
        return {"id": req["id"], "ok": False, "error": (_items_kind if items else _phone_kind)(err)}


def _sweep() -> None:
    """The second line behind core, which gives each helper a temp folder of its own
    (silas-findmy-*) and removes it once the helper has ended. One core couldn't remove sits
    beside this helper's own: deleted here when untouched for longer than a helper lives idle,
    so a helper running beside this one keeps its folder. Cookie folders an older helper left in
    a shared temp folder go the same way."""
    here = Path(tempfile.gettempdir())
    roots = [here, here.parent] if here.name.startswith("silas-findmy-") else [here]
    for root in roots:
        try:
            for old in root.glob("silas-findmy-*"):
                if old != here and time.time() - old.stat().st_mtime > 2 * PENDING_SECONDS:
                    shutil.rmtree(old, ignore_errors=True)
        except OSError:
            pass


def main() -> None:
    _sweep()
    try:
        while True:
            line = sys.stdin.readline()
            if line == "":
                break
            if not line.strip():
                continue
            out = answer(line)
            _PROTOCOL.write(json.dumps(out, separators=(",", ":"), ensure_ascii=True) + "\n")
            _PROTOCOL.flush()
    finally:
        _pending.clear()
        for folder in list(_folders):
            _remove(folder)


if __name__ == "__main__":
    main()
