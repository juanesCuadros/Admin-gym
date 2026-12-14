"""
QR firmado de entrada (E-44). Formato compartido con la estación (`acceso/credencial.rs`).

Qué lleva el QR
---------------
    "GD1" + base32( contenido[40] || firma[64] )        → 170 caracteres

    contenido (40 bytes, big-endian):
      0      versión del formato (1)
      1      kid: qué llave firmó (1–255)
      2–17   id del gimnasio (uuid)
      18–33  id del socio (uuid)
      34–37  serie (uint32): sube cada vez que el QR se reemplaza
      38–39  vencimiento: días desde el 2000-01-01 (uint16)

    firma = Ed25519( "GymDesk-QR-v1" || contenido )

Por qué así
-----------
- **Base32 (A–Z y 2–7)**: el lector de códigos se comporta como un teclado. Con la distribución latinoamericana,
  símbolos como `-`, `_` o `"` pueden escribirse mal; letras y números siempre llegan bien. Si el lector deja
  el Bloq Mayús activo llegan en minúscula: al leer se pasa a mayúscula.
- **Binario y no JSON**: 104 bytes, así el QR queda pequeño y se lee rápido en una pantalla de celular.
- **Prefijo de dominio** en lo firmado: una firma hecha con esta llave para otra cosa no sirve como QR.
- **Ed25519 es determinista**: el mismo contenido da siempre la misma firma. Por eso la base no guarda la firma:
  se recalcula al mostrar el QR.
"""
import base64
import struct
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Optional
from uuid import UUID

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

PREFIJO = "GD1"
VERSION = 1
DOMINIO = b"GymDesk-QR-v1"
EPOCA = date(2000, 1, 1)
_FORMATO = ">BB16s16sIH"
LARGO_CONTENIDO = struct.calcsize(_FORMATO)  # 40
LARGO_FIRMA = 64


class CredencialInvalida(ValueError):
    """El texto leído no es un QR de GymDesk, está alterado o lo firmó otra llave."""


@dataclass(frozen=True)
class DatosCredencial:
    kid: int
    gimnasio_id: UUID
    deportista_id: UUID
    serie: int
    vence: date


def _contenido(d: DatosCredencial) -> bytes:
    dias = (d.vence - EPOCA).days
    if not 0 <= dias <= 0xFFFF:
        raise ValueError("El vencimiento está fuera del rango del QR (2000–2179).")
    if not 1 <= d.kid <= 255:
        raise ValueError("kid fuera de rango.")
    return struct.pack(_FORMATO, VERSION, d.kid, d.gimnasio_id.bytes, d.deportista_id.bytes, d.serie, dias)


def llave_desde_semilla(semilla_hex: str) -> Ed25519PrivateKey:
    return Ed25519PrivateKey.from_private_bytes(bytes.fromhex(semilla_hex))


def publica_hex(llave: Ed25519PrivateKey) -> str:
    return llave.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()


def firmar(datos: DatosCredencial, llave: Ed25519PrivateKey) -> str:
    contenido = _contenido(datos)
    firma = llave.sign(DOMINIO + contenido)
    return PREFIJO + base64.b32encode(contenido + firma).decode("ascii").rstrip("=")


def decodificar(codigo: str) -> tuple[DatosCredencial, bytes, bytes]:
    """Separa el QR en (datos, contenido, firma) sin verificar la firma."""
    texto = codigo.strip().upper()
    if not texto.startswith(PREFIJO):
        raise CredencialInvalida("No es un QR de GymDesk.")
    cuerpo = texto[len(PREFIJO):]
    try:
        crudo = base64.b32decode(cuerpo + "=" * (-len(cuerpo) % 8))
    except Exception:
        raise CredencialInvalida("El QR está incompleto o mal leído.")
    if len(crudo) != LARGO_CONTENIDO + LARGO_FIRMA:
        raise CredencialInvalida("El QR está incompleto o mal leído.")
    contenido, firma = crudo[:LARGO_CONTENIDO], crudo[LARGO_CONTENIDO:]
    version, kid, gym, dep, serie, dias = struct.unpack(_FORMATO, contenido)
    if version != VERSION:
        raise CredencialInvalida("Versión de QR desconocida.")
    datos = DatosCredencial(kid=kid, gimnasio_id=UUID(bytes=gym), deportista_id=UUID(bytes=dep),
                            serie=serie, vence=EPOCA + timedelta(days=dias))
    return datos, contenido, firma


def verificar(codigo: str, publicas: dict[int, bytes]) -> DatosCredencial:
    """Comprueba formato y firma. `publicas` es {kid: llave pública cruda de 32 bytes}."""
    datos, contenido, firma = decodificar(codigo)
    cruda = publicas.get(datos.kid)
    if cruda is None:
        raise CredencialInvalida("El QR lo firmó una llave que esta estación no conoce.")
    try:
        Ed25519PublicKey.from_public_bytes(cruda).verify(firma, DOMINIO + contenido)
    except InvalidSignature:
        raise CredencialInvalida("La firma del QR no es válida.")
    return datos


def llave_configurada() -> Optional[tuple[int, Ed25519PrivateKey]]:
    """(kid, llave) desde la configuración, o None si el servidor no tiene llave."""
    from app.core.config import settings

    if not settings.CREDENCIAL_QR_LLAVE_PRIVADA:
        return None
    return settings.CREDENCIAL_QR_KID, llave_desde_semilla(settings.CREDENCIAL_QR_LLAVE_PRIVADA)
