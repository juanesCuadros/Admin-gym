"""
Cifrado de las credenciales de Factus (AES-256-GCM): nonce de 12 bytes + texto cifrado + tag; el id del
gimnasio (platform.tenant.id) va como dato asociado, así un valor copiado a otro gimnasio no se descifra.

COPIA INTENCIONAL de `producto/gym-jefe-api/app/modules/facturacion/cifrado.py`: aquí se cifra al guardar y allá
se descifra al transmitir. Si una cambia, la otra también. Las dos leen `FACTUS_ENCRYPTION_KEY`.
"""
import os
from typing import Optional

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.core.config import settings


class CifradoNoDisponible(Exception):
    pass


def _llave() -> bytes:
    try:
        llave = bytes.fromhex((settings.FACTUS_ENCRYPTION_KEY or "").strip())
    except ValueError:
        raise CifradoNoDisponible("FACTUS_ENCRYPTION_KEY no es hexadecimal")
    if len(llave) != 32:
        raise CifradoNoDisponible("FACTUS_ENCRYPTION_KEY no está configurada en el servidor")
    return llave


def cifrar(texto: str, tenant_id: str) -> bytes:
    nonce = os.urandom(12)
    return nonce + AESGCM(_llave()).encrypt(nonce, texto.encode("utf-8"), str(tenant_id).encode())


def descifrar(dato: Optional[bytes], tenant_id: str) -> Optional[str]:
    if dato is None:
        return None
    dato = bytes(dato)
    try:
        return AESGCM(_llave()).decrypt(dato[:12], dato[12:], str(tenant_id).encode()).decode("utf-8")
    except CifradoNoDisponible:
        raise
    except Exception as exc:
        raise CifradoNoDisponible("No se pudo descifrar la credencial") from exc
