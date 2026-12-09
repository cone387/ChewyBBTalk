"""SSRF validation for S3 endpoint URLs."""

import ipaddress
import socket
from urllib.parse import urlsplit

from core.errors import fail

CLOUD_METADATA_NETWORKS = (
    ipaddress.ip_network('169.254.0.0/16'),
    ipaddress.ip_network('100.64.0.0/10'),
    ipaddress.ip_network('fd00:ec2::/32'),
)


def _is_blocked_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return _is_blocked_ip(ip.ipv4_mapped)
    if (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
        or not ip.is_global
    ):
        return True
    return any(ip in network for network in CLOUD_METADATA_NETWORKS)


def _parse_ip(value: str):
    cleaned = value.split('%', 1)[0]
    try:
        return ipaddress.ip_address(cleaned)
    except ValueError:
        return None


def validate_s3_endpoint(url: str | None, settings) -> str:
    """Validate an S3 endpoint URL against protocol and SSRF rules.

    Empty values are allowed and fall back to the default AWS S3 endpoint.
    """
    if url is None:
        return ''
    if not isinstance(url, str):
        fail(400, 'S3 Endpoint 地址格式无效')
    value = url.strip()
    if not value:
        return ''
    if any(ch.isspace() or ord(ch) < 32 for ch in value):
        fail(400, 'S3 Endpoint 地址格式无效')

    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        fail(400, 'S3 Endpoint 地址格式无效')

    scheme = parsed.scheme.lower()
    if scheme == 'http':
        if not settings.s3_allow_http_endpoint:
            fail(
                400,
                'S3 Endpoint 仅允许使用 HTTPS（自托管局域网环境请显式开启 S3_ALLOW_HTTP_ENDPOINT）',
            )
    elif scheme != 'https':
        fail(400, 'S3 Endpoint 仅支持 HTTPS 协议')

    if parsed.username is not None or parsed.password is not None:
        fail(400, 'S3 Endpoint 不允许包含认证凭据')

    host = parsed.hostname
    if not host:
        fail(400, 'S3 Endpoint 缺少有效主机名')

    if settings.s3_allow_private_endpoints:
        return value

    normalized_host = host.rstrip('.').lower()
    if normalized_host == 'localhost' or normalized_host.endswith('.localhost'):
        fail(
            400,
            'S3 Endpoint 不允许指向回环、内网或云元数据地址（自托管局域网环境请显式开启 S3_ALLOW_PRIVATE_ENDPOINTS）',
        )

    literal = _parse_ip(host)
    if literal is not None:
        if _is_blocked_ip(literal):
            fail(
                400,
                'S3 Endpoint 不允许指向回环、内网或云元数据地址（自托管局域网环境请显式开启 S3_ALLOW_PRIVATE_ENDPOINTS）',
            )
        return value

    try:
        infos = socket.getaddrinfo(
            host,
            port or (443 if scheme == 'https' else 80),
            type=socket.SOCK_STREAM,
        )
    except OSError:
        fail(400, '无法解析 S3 Endpoint 主机地址，请检查域名配置')

    if not infos:
        fail(400, '无法解析 S3 Endpoint 主机地址，请检查域名配置')

    for _, _, _, _, sockaddr in infos:
        resolved = _parse_ip(str(sockaddr[0]))
        if resolved is None or _is_blocked_ip(resolved):
            fail(
                400,
                'S3 Endpoint 解析到不允许的回环、内网或云元数据地址（自托管局域网环境请显式开启 S3_ALLOW_PRIVATE_ENDPOINTS）',
            )

    return value
