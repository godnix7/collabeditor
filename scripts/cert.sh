#!/bin/sh
# Self-signed certificate so voice and clipboard work from other devices (they need HTTPS).
# Usage: sh scripts/cert.sh 192.168.1.20
set -e
ip="${1:?pass this computer's network address, e.g. sh scripts/cert.sh 192.168.1.20}"
mkdir -p certs
MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days 365 -keyout certs/key.pem -out certs/cert.pem \
  -subj "/CN=CodeRoom" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:$ip"
echo "Start with: HTTPS_CERT=certs/cert.pem HTTPS_KEY=certs/key.pem npm start"
