"""
Cifrado de las credenciales de Factus (AES-256-GCM).

Formato guardado (bytea): nonce de 12 bytes + texto cifrado + tag de 16 bytes. El id del gimnasio va como
dato asociado (AAD): un valor copiado a la fila de otro gimnasio no se descifra.

COPIA INTENCIONAL de `plataforma/super-admin-api/app/core/cifrado_factus.py`: el Super-Admin cifra al
guardar y este servicio descifra al transmitir. Si una cambia, la otra también. Las dos leen la misma
llave `FACTUS_ENCRYPTION_KEY` (64 caracteres hexadecimales).
"""
import os
from typing import Optional
from uuid import UUID

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.core.config import settings


class CifradoNoDisponible(Exception):
    """La llave no está configurada o el dato no corresponde (corrupto o de otro gimnasio)."""


def _llave() -> bytes:
    valor = (settings.FACTUS_ENCRYPTION_KEY or "").strip()
    try:
        llave = bytes.fromhex(valor)
    except ValueError:
        raise CifradoNoDisponible("FACTUS_ENCRYPTION_KEY no es hexadecimal")
    if len(llave) != 32:
        raise CifradoNoDisponible("FACTUS_ENCRYPTION_KEY no está configurada en el servidor")
    return llave


def cifrar(texto: str, gimnasio_id: UUID) -> bytes:
    nonce = os.urandom(12)
    return nonce + AESGCM(_llave()).encrypt(nonce, texto.encode("utf-8"), str(gimnasio_id).encode())


def descifrar(dato: Optional[bytes], gimnasio_id: UUID) -> Optional[str]:
    if dato is None:
        return None
    dato = bytes(dato)
    if len(dato) < 28:
        raise CifradoNoDisponible("Credencial cifrada inválida")
    try:
        return AESGCM(_llave()).decrypt(dato[:12], dato[12:], str(gimnasio_id).encode()).decode("utf-8")
    except CifradoNoDisponible:
        raise
    except Exception as exc:  # InvalidTag: corrupto, otra llave u otro gimnasio
        raise CifradoNoDisponible("No se pudo descifrar la credencial") from exc
