#!/usr/bin/env python3
"""Run a command on the Vertex development host using a private SSH connection."""
# /// script
# requires-python = ">=3.10"
# dependencies = ["paramiko>=3.5,<5"]
# ///

import argparse
import base64
import hashlib
import hmac
import json
import socket
import sys

import paramiko

HOST = "115.120.248.11"
PORT = 8798
HOST_KEY = "SHA256:dOFGW0V+biaqsq+Qsw40wTSJzH/0cyGP9CI1rwK3kZ4"


def fingerprint(key):
    digest = hashlib.sha256(key.asbytes()).digest()
    return "SHA256:" + base64.b64encode(digest).decode().rstrip("=")


def run(command, login):
    with socket.create_connection((HOST, PORT), timeout=10) as connection:
        with paramiko.Transport(connection) as transport:
            transport.get_security_options().key_types = ("ssh-ed25519",)
            transport.start_client(timeout=10)
            if not hmac.compare_digest(fingerprint(transport.get_remote_server_key()), HOST_KEY):
                raise RuntimeError("开发机 SSH 主机密钥不匹配")
            transport.auth_password(login["user"], login["password"], fallback=False)
            with transport.open_session(timeout=10) as channel:
                channel.set_combine_stderr(True)
                channel.exec_command(command)
                channel.shutdown_write()
                while chunk := channel.recv(32768):
                    sys.stdout.buffer.write(chunk)
                    sys.stdout.buffer.flush()
                return channel.recv_exit_status()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", help="远端 shell 命令")
    args = parser.parse_args()
    try:
        return run(args.command, json.load(sys.stdin))
    except (KeyError, OSError, RuntimeError, ValueError, paramiko.SSHException) as exc:
        print(f"SSH 连接失败（{type(exc).__name__}）", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
