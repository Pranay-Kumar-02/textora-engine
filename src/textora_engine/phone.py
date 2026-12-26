"""Open a personal library on a phone in the same Wi-Fi."""

import ipaddress
import socket
from contextlib import contextmanager
from typing import Iterator, List, NamedTuple, Optional

from textora_engine.db import APIKeyRepository
from textora_engine.domain.entities import Role
from textora_engine.security.auth import APIKeyManager

COMPUTER_KEY = "This computer (textora app --phone)"
PHONE_KEY = "Phone (textora app --phone)"


class PersonalKeys(NamedTuple):
    computer: str
    phone: str


@contextmanager
def personal_keys(keys: APIKeyRepository) -> Iterator[PersonalKeys]:
    """
    Make a key for the browser on this computer, and one that a phone can take.

    The computer's key ends with the server. The phone's key stays valid once a phone has used it, so
    the phone does not have to be connected again. Codes that no phone used stop working.
    """
    def clean_up() -> None:
        for key in keys.list_keys("default_org"):
            if not key.revoked and (key.name == COMPUTER_KEY or (key.name == PHONE_KEY and not key.last_used_at)):
                keys.revoke_key(key.id)

    def create(name: str, role: Role) -> str:
        key, raw_key = APIKeyManager.generate_key("default_org", "default_project", name=name, role=role)
        keys.create_key(key)
        return raw_key

    # Left over when the computer was switched off while Textora was running
    clean_up()
    try:
        yield PersonalKeys(create(COMPUTER_KEY, Role.OWNER), create(PHONE_KEY, Role.MEMBER))
    finally:
        clean_up()


def key_link(address: str, key: str) -> str:
    """A link that signs in. Browsers do not send the part after # to the server, so it stays out of logs."""
    return f"{address}/app/#/key/{key}"


def home_addresses(found: Optional[List[str]] = None) -> List[str]:
    """This computer's addresses in private networks, the most likely one first."""
    if found is None:
        found = []
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            try:
                # Sends nothing, it only asks the system which address it would use
                probe.connect(("192.168.255.254", 9))
                found.append(probe.getsockname()[0])
            except OSError:
                pass
        try:
            found += [entry[4][0] for entry in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)]
        except OSError:
            pass
    home = [ipaddress.ip_network(n) for n in ("192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12")]
    placed = {a: next((i for i, n in enumerate(home) if ipaddress.ip_address(a) in n), None) for a in found}
    # Home routers mostly use the first range. Virtual machines and containers often use the last
    return sorted((a for a, place in placed.items() if place is not None), key=lambda a: placed[a])


def qr_code(text: str) -> str:
    """The text as a code for a phone's camera, drawn with characters for a dark terminal."""
    import io

    import segno

    drawing = io.StringIO()
    segno.make(text, error="l", micro=False).terminal(drawing, border=2, compact=True)
    return drawing.getvalue()
