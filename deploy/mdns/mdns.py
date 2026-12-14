"""Announce "<MDNS_NAME>.local" on the LAN with mDNS, so people type a name instead of an IP.

Runs in its own small container on the host network (multicast must reach the LAN).
It only answers for ONE name -> LAN_IP; it does not touch the host's own hostname or DNS.
"""
import os
import signal
import socket
import sys
import threading

from zeroconf import IPVersion, ServiceInfo, Zeroconf


def lan_ip() -> str:
    """LAN_IP if set, otherwise the address this machine uses to reach the network."""
    ip = os.environ.get('LAN_IP', '').strip()
    if ip and not ip.startswith('127.'):
        return ip
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('192.0.2.1', 9))      # no packet is sent; this only picks the outgoing interface
        return s.getsockname()[0]
    finally:
        s.close()


def main() -> int:
    name = (os.environ.get('MDNS_NAME', '') or 'dilion-it').strip().lower().removesuffix('.local')
    port = int(os.environ.get('HTTP_PORT', '80') or 80)
    ip = lan_ip()
    host = f'{name}.local.'
    info = ServiceInfo(
        '_http._tcp.local.',
        f'Dilion IT ({name})._http._tcp.local.',
        addresses=[socket.inet_aton(ip)],
        port=port,
        server=host,
        properties={'path': '/'},
    )
    zc = Zeroconf(interfaces=[ip], ip_version=IPVersion.V4Only)
    zc.register_service(info, allow_name_change=False)
    print(f'mDNS: http://{name}.local{"" if port == 80 else f":{port}"}/ -> {ip}', flush=True)

    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    stop.wait()
    zc.unregister_service(info)
    zc.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
