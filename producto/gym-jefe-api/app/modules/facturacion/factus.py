"""
Cliente HTTP de Factus (API v2).

Lo que aprendió CaféPOS en producción y se respeta aquí:
- Se autentica en cada intento (grant_type=password); el volumen es bajo.
- Timeout corto (FACTUS_TIMEOUT_SEGUNDOS): un Factus lento no puede dejar nada esperando.
- NUNCA se registran credenciales en el log; del token solo se usa el valor.
- El cuerpo de un 4xx de `bills/validate` o `credit-notes/validate` sí se guarda (recortado): es el
  detalle de qué campo rechazó Factus, y nunca contiene credenciales.

En las pruebas, `TRANSPORTE` se reemplaza por un `httpx.MockTransport` que responde como el sandbox.
"""
import logging
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

import httpx

from app.core.config import settings

logger = logging.getLogger(__name__)

URL_SANDBOX = "https://api-sandbox.factus.com.co"
URL_PRODUCCION = "https://api.factus.com.co"
MAX_DETALLE = 1000

# Solo para pruebas: transporte HTTP alterno. None = red real.
TRANSPORTE: Optional[httpx.AsyncBaseTransport] = None


@dataclass
class Credenciales:
    client_id: str
    client_secret: str
    username: str
    password: str
    ambiente: str  # 'pruebas' | 'produccion'


@dataclass
class Resultado:
    """
    `tipo`:
      - aceptado: la DIAN validó el documento.
      - rechazado: Factus o la DIAN lo rechazaron por su contenido (no se arregla reintentando igual).
      - fallo_temporal: red, timeout, 5xx o autenticación. Se reintenta.
    """
    tipo: str
    mensaje: Optional[str] = None
    numero: Optional[str] = None
    cufe: Optional[str] = None
    qr_url: Optional[str] = None
    public_url: Optional[str] = None
    totales: Optional[Dict[str, Any]] = None
    observaciones: Optional[str] = None
    datos: Dict[str, Any] = field(default_factory=dict)


class ErrorFactus(Exception):
    def __init__(self, mensaje: str, temporal: bool = True):
        super().__init__(mensaje)
        self.mensaje = mensaje
        self.temporal = temporal


def _base(ambiente: str) -> str:
    return URL_PRODUCCION if ambiente == "produccion" else URL_SANDBOX


def _cliente() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=settings.FACTUS_TIMEOUT_SEGUNDOS, transport=TRANSPORTE)


def _detalle(r: httpx.Response) -> str:
    cuerpo = r.text or ""
    if len(cuerpo) > MAX_DETALLE:
        cuerpo = cuerpo[:MAX_DETALLE] + "…(recortado)"
    return f"{r.status_code} {cuerpo}".strip()


async def _token(c: httpx.AsyncClient, cred: Credenciales) -> str:
    try:
        r = await c.post(
            f"{_base(cred.ambiente)}/oauth/token",
            data={
                "grant_type": "password",
                "client_id": cred.client_id,
                "client_secret": cred.client_secret,
                "username": cred.username,
                "password": cred.password,
            },
            headers={"Accept": "application/json"},
        )
    except httpx.HTTPError as exc:
        logger.warning("Factus no respondió al autenticar: %s", type(exc).__name__)
        raise ErrorFactus("Factus no respondió al autenticar")
    if r.status_code != 200:
        # Solo el status: la respuesta de /oauth/token no se registra.
        logger.warning("Factus rechazó la autenticación: %s", r.status_code)
        raise ErrorFactus(f"No se pudo autenticar contra Factus ({r.status_code})")
    token = (r.json() or {}).get("access_token")
    if not token:
        raise ErrorFactus("Factus no devolvió el token de acceso")
    return token


def observaciones_de(data: Dict[str, Any]) -> Optional[str]:
    """`data.errors` de Factus: notificaciones de la DIAN que no implican rechazo."""
    errores = data.get("errors")
    if not errores:
        return None
    if isinstance(errores, dict):
        partes = [f"{k}: {v}" for k, v in errores.items()]
    elif isinstance(errores, list):
        partes = [str(e) for e in errores]
    else:
        partes = [str(errores)]
    return "; ".join(partes)[:4000] or None


def _resultado_documento(r: httpx.Response) -> Resultado:
    if r.status_code >= 500:
        return Resultado("fallo_temporal", f"Factus no está disponible: {_detalle(r)}")
    if r.status_code == 401:
        return Resultado("fallo_temporal", "Factus no aceptó el token de acceso")
    if r.status_code >= 400:
        return Resultado("rechazado", f"Factus rechazó el documento: {_detalle(r)}")
    try:
        data = (r.json() or {}).get("data") or {}
    except ValueError:
        return Resultado("fallo_temporal", "Respuesta de Factus que no es JSON")
    links = data.get("links") or {}
    res = Resultado(
        "aceptado" if data.get("is_validated") else "rechazado",
        numero=data.get("number"),
        cufe=data.get("cufe") or data.get("cude"),
        qr_url=links.get("qr"),
        public_url=links.get("public_url"),
        totales=data.get("totals"),
        observaciones=observaciones_de(data),
        datos=data,
    )
    if res.tipo == "rechazado":
        res.mensaje = "La DIAN no validó el documento" + (f": {res.observaciones}" if res.observaciones else "")
    return res


async def validar_factura(cred: Credenciales, cuerpo: Dict[str, Any]) -> Resultado:
    return await _validar(cred, "/v2/bills/validate", cuerpo)


async def validar_nota_credito(cred: Credenciales, cuerpo: Dict[str, Any]) -> Resultado:
    return await _validar(cred, "/v2/credit-notes/validate", cuerpo)


async def _validar(cred: Credenciales, ruta: str, cuerpo: Dict[str, Any]) -> Resultado:
    try:
        async with _cliente() as c:
            token = await _token(c, cred)
            r = await c.post(
                f"{_base(cred.ambiente)}{ruta}",
                json=cuerpo,
                headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
            )
    except ErrorFactus as exc:
        return Resultado("fallo_temporal", exc.mensaje)
    except httpx.HTTPError as exc:
        logger.warning("Factus no respondió en %s: %s", ruta, type(exc).__name__)
        return Resultado("fallo_temporal", "Factus no respondió a tiempo")
    if r.status_code >= 400:
        logger.warning("Factus %s respondió %s", ruta, _detalle(r))
    return _resultado_documento(r)


async def enviar_correo(cred: Credenciales, numero: str, correo: str) -> Optional[str]:
    """Devuelve None si salió, o el motivo si no."""
    try:
        async with _cliente() as c:
            token = await _token(c, cred)
            r = await c.post(
                f"{_base(cred.ambiente)}/v2/bills/{numero}/send-email",
                json={"email": correo},
                headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
            )
    except ErrorFactus as exc:
        return exc.mensaje
    except httpx.HTTPError:
        return "Factus no respondió a tiempo"
    return None if r.status_code < 400 else f"Factus no pudo enviar el correo: {_detalle(r)}"


def rangos_de(respuesta: Any) -> List[Dict[str, Any]]:
    """Normaliza `GET /v2/numbering-ranges` (la lista puede venir en data o en data.data)."""
    data = (respuesta or {}).get("data", respuesta)
    if isinstance(data, dict):
        data = data.get("data", [])
    return [r for r in (data or []) if isinstance(r, dict)]
