#!/bin/sh
# Makes a THROWAWAY CA and a certificate for turn.neoqlick.com (SAN) in the folder given as $1:
# ca.pem, fullchain.pem (the certificate), privkey.pem. Only for tests (CI and local). The serial
# of the certificate is $2 when given (so a test can make a second, different one under the same
# CA). Needs openssl.
set -eu
dir="${1:?folder}"
serial="${2:-}"
mkdir -p "$dir"
cd "$dir"
if [ ! -f ca.pem ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 2 \
    -subj "/CN=Neoqlick test CA" 2>/dev/null
fi
openssl req -newkey rsa:2048 -nodes -keyout privkey.pem -out turn.csr -subj "/CN=turn.neoqlick.com" 2>/dev/null
printf 'subjectAltName=DNS:turn.neoqlick.com\nextendedKeyUsage=serverAuth\n' >turn.ext
if [ -n "$serial" ]; then
  openssl x509 -req -in turn.csr -CA ca.pem -CAkey ca.key -set_serial "$serial" \
    -out fullchain.pem -days 2 -extfile turn.ext 2>/dev/null
else
  openssl x509 -req -in turn.csr -CA ca.pem -CAkey ca.key -CAcreateserial \
    -out fullchain.pem -days 2 -extfile turn.ext 2>/dev/null
fi
rm -f turn.csr turn.ext
