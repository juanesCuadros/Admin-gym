"""
Genera la llave Ed25519 que firma los QR de entrada (E-44).

Uso (lo corre Juan, nunca un agente):
    python scripts/generar_llave_qr.py RUTA_DEL_ARCHIVO

Escribe en RUTA_DEL_ARCHIVO las dos líneas para el .env del servidor:
    CREDENCIAL_QR_LLAVE_PRIVADA=<64 caracteres hexadecimales>
    CREDENCIAL_QR_KID=1
y en pantalla muestra SOLO la llave pública (no es secreta: las estaciones la reciben por /sync/pull).

La privada no se imprime. Si se pierde, los QR ya entregados dejan de poder mostrarse y hay que emitir
una llave nueva con otro KID. Guárdala en el respaldo cifrado, igual que el resto del .env.
"""
import os
import sys

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat, PublicFormat


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    ruta = sys.argv[1]
    if os.path.exists(ruta):
        print(f"Ya existe {ruta}: no se sobrescribe una llave.")
        return 1
    llave = Ed25519PrivateKey.generate()
    semilla = llave.private_bytes(Encoding.Raw, PrivateFormat.Raw, NoEncryption()).hex()
    publica = llave.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()
    with open(ruta, "x", encoding="utf-8") as f:
        f.write(f"CREDENCIAL_QR_LLAVE_PRIVADA={semilla}\nCREDENCIAL_QR_KID=1\n")
    print(f"Llave escrita en {ruta}. Cópiala al .env del servidor y borra el archivo.")
    print(f"Llave pública (kid 1): {publica}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
