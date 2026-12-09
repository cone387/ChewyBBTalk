import socket
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from core.errors import APIError
from storage.security import validate_s3_endpoint


def make_settings(*, allow_private=False, allow_http=False):
    return SimpleNamespace(
        s3_allow_private_endpoints=allow_private,
        s3_allow_http_endpoint=allow_http,
    )


def addrinfo(ip, family=socket.AF_INET):
    return [(family, socket.SOCK_STREAM, 6, '', (ip, 443))]


@pytest.mark.parametrize('value', [None, '', '   '])
def test_empty_endpoint_allowed(value):
    assert validate_s3_endpoint(value, make_settings()) == ''


@pytest.mark.parametrize(
    'url',
    [
        'http://s3.example.com',
        'ftp://s3.example.com',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'https://user:pass@s3.example.com',
        'https://user@s3.example.com',
        'https:///missing-host',
        'https://s3.example.com:badport',
        'https://s3.example.com\nheader:1',
        'https://localhost:9000',
        'https://sub.localhost:9000',
        'https://127.0.0.1:9000',
        'https://[::1]:9000',
        'https://10.0.0.5:9000',
        'https://172.16.0.5:9000',
        'https://192.168.1.10:9000',
        'https://169.254.169.254',
        'https://100.100.100.200',
        'https://0.0.0.0',
        'https://224.0.0.1',
        'https://[fe80::1]',
        'https://[fc00::1]',
        'https://[fd00:ec2::254]',
        'https://[::ffff:127.0.0.1]',
        'https://[::ffff:169.254.169.254]',
    ],
)
def test_disallowed_endpoints_rejected_by_default(url):
    with pytest.raises(APIError) as exc:
        validate_s3_endpoint(url, make_settings())
    assert exc.value.status == 400


@pytest.mark.parametrize(
    'ips',
    [
        ['127.0.0.1'],
        ['169.254.169.254'],
        ['10.1.2.3'],
        ['93.184.216.34', '192.168.1.2'],
        ['fd00:ec2::254'],
    ],
)
def test_dns_resolving_to_blocked_ip_rejected(ips):
    infos = [
        (socket.AF_INET6 if ':' in ip else socket.AF_INET, socket.SOCK_STREAM, 6, '', (ip, 443))
        for ip in ips
    ]
    with patch('storage.security.socket.getaddrinfo', return_value=infos):
        with pytest.raises(APIError) as exc:
            validate_s3_endpoint('https://evil.example.com', make_settings())
    assert exc.value.status == 400


def test_dns_resolution_failure_rejected():
    with patch('storage.security.socket.getaddrinfo', side_effect=socket.gaierror('nxdomain')):
        with pytest.raises(APIError) as exc:
            validate_s3_endpoint('https://nonexistent.invalid', make_settings())
    assert exc.value.status == 400


def test_public_https_endpoint_allowed():
    with patch('storage.security.socket.getaddrinfo', return_value=addrinfo('93.184.216.34')):
        assert (
            validate_s3_endpoint('  https://s3.example.com:8443/prefix  ', make_settings())
            == 'https://s3.example.com:8443/prefix'
        )


def test_lan_minio_requires_explicit_flags():
    lan_http = 'http://192.168.1.10:9000'
    lan_https = 'https://192.168.1.10:9000'

    with pytest.raises(APIError):
        validate_s3_endpoint(lan_http, make_settings(allow_private=True, allow_http=False))
    with pytest.raises(APIError):
        validate_s3_endpoint(lan_http, make_settings(allow_private=False, allow_http=True))

    assert validate_s3_endpoint(lan_https, make_settings(allow_private=True, allow_http=False)) == lan_https
    assert validate_s3_endpoint(lan_http, make_settings(allow_private=True, allow_http=True)) == lan_http
