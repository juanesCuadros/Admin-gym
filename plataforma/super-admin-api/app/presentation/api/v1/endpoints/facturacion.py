"""
Facturación electrónica de cada gimnasio (decisión 3 de Juan, 02-dic-2026): MVC hace el trámite con Factus a
nombre de cada gimnasio y desde aquí carga sus credenciales, el NIT, los rangos y la habilitación.

- Las credenciales son de SOLO ESCRITURA: se guardan cifradas en platform.facturacion_config y nunca vuelven a
  salir (ni aquí, ni en la auditoría, ni en el log).
- "Probar conexión" se autentica en Factus y trae los rangos de numeración para elegir el de facturas y el de
  notas crédito.
- No se habilita sin credenciales, conexión verificada y los dos rangos (lección de CaféPOS: sin rango de notas
  crédito, anular una venta facturada no le avisa a la DIAN).
- El IVA por tipo de ítem y el código DIAN de cada medio de pago los pone el Jefe en la web.
"""
from datetime import date, datetime
from typing import Any, Dict, List, Literal, Optional

import httpx
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.cifrado_factus import CifradoNoDisponible, cifrar, descifrar
from app.core.config import settings
from app.core.dependencies import get_current_admin_user
from app.core.exceptions import AppException, BusinessRuleException, EntityNotFoundException
from app.infrastructure.database.session import get_db
from app.infrastructure.models.superadmin_models import Gimnasio, UsuarioInterno
from app.infrastructure.repositories.audit_repository import AuditRepository

router = APIRouter(prefix="/admin/gyms/{gym_id}/facturacion", tags=["Facturación electrónica"])

URL_SANDBOX = "https://api-sandbox.factus.com.co"
URL_PRODUCCION = "https://api.factus.com.co"
# Solo para pruebas: transporte HTTP alterno. None = red real.
TRANSPORTE: Optional[httpx.BaseTransport] = None


class FacturacionGymDto(BaseModel):
    habilitada: bool = False
    ambiente: str = "pruebas"
    nit: Optional[str] = None
    dv: Optional[str] = None
    razon_social: Optional[str] = None
    credenciales_cargadas: bool = False
    usuario_factus: Optional[str] = None  # enmascarado
    rango_factura_id: Optional[int] = None
    rango_nota_credito_id: Optional[int] = None
    rango_prefijo: Optional[str] = None
    rango_desde: Optional[int] = None
    rango_hasta: Optional[int] = None
    rango_actual: Optional[int] = None
    resolucion_numero: Optional[str] = None
    resolucion_vence: Optional[date] = None
    conexion_verificada_en: Optional[datetime] = None
    conexion_error: Optional[str] = None
    faltantes: List[str] = Field(default_factory=list)


class ActualizarFacturacionRequest(BaseModel):
    ambiente: Literal["pruebas", "produccion"]
    nit: Optional[str] = Field(None, pattern=r"^\d{5,15}$")
    dv: Optional[str] = Field(None, pattern=r"^\d$")
    razon_social: Optional[str] = Field(None, max_length=200)
    rango_factura_id: Optional[int] = Field(None, ge=1)
    rango_nota_credito_id: Optional[int] = Field(None, ge=1)
    habilitada: bool = False


class CredencialesFactusRequest(BaseModel):
    client_id: str = Field(..., min_length=1, max_length=255)
    client_secret: str = Field(..., min_length=1, max_length=255)
    username: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=1, max_length=255)


class RangoFactusDto(BaseModel):
    id: int
    documento: Optional[str] = None
    prefijo: Optional[str] = None
    desde: Optional[int] = None
    hasta: Optional[int] = None
    actual: Optional[int] = None
    resolucion: Optional[str] = None
    vence: Optional[str] = None
    activo: Optional[bool] = None


class ProbarConexionResponse(BaseModel):
    ok: bool
    mensaje: str
    rangos: List[RangoFactusDto] = Field(default_factory=list)


def _tenant_id(db: Session, gym_id: str) -> str:
    gym = db.query(Gimnasio).filter(Gimnasio.id == gym_id).first()
    if not gym:
        raise EntityNotFoundException("Gimnasio", gym_id)
    return str(gym.gimnasio_id)


def _fila(db: Session, tenant_id: str) -> Optional[Dict[str, Any]]:
    fila = db.execute(text("SELECT * FROM platform.facturacion_config WHERE gimnasio_id = :g"), {"g": tenant_id}).mappings().first()
    return dict(fila) if fila else None


def _enmascarar(usuario: Optional[str]) -> Optional[str]:
    if not usuario:
        return None
    nombre, _, dominio = usuario.partition("@")
    visible = nombre[:2] if len(nombre) > 2 else nombre[:1]
    return f"{visible}***" + (f"@{dominio}" if dominio else "")


def _faltantes(f: Optional[Dict[str, Any]]) -> List[str]:
    if not f:
        return ["CREDENCIALES", "CONEXION", "RANGO_FACTURA", "RANGO_NOTA_CREDITO"]
    faltan = []
    if not all(f[c] for c in ("cred_client_id", "cred_client_secret", "cred_username", "cred_password")):
        faltan.append("CREDENCIALES")
    if not f["conexion_verificada_en"]:
        faltan.append("CONEXION")
    if not f["rango_factura_id"]:
        faltan.append("RANGO_FACTURA")
    if not f["rango_nota_credito_id"]:
        faltan.append("RANGO_NOTA_CREDITO")
    return faltan


def _dto(f: Optional[Dict[str, Any]], tenant_id: str) -> FacturacionGymDto:
    if not f:
        return FacturacionGymDto(faltantes=_faltantes(None))
    usuario = None
    try:
        usuario = _enmascarar(descifrar(f["cred_username"], tenant_id))
    except CifradoNoDisponible:
        usuario = "(no se pudo leer)"
    return FacturacionGymDto(
        **{k: f[k] for k in FacturacionGymDto.model_fields if k in f},
        credenciales_cargadas=not ("CREDENCIALES" in _faltantes(f)),
        usuario_factus=usuario,
        faltantes=_faltantes(f),
    )


def _asegurar_fila(db: Session, tenant_id: str) -> None:
    db.execute(
        text("INSERT INTO platform.facturacion_config (gimnasio_id) VALUES (:g) ON CONFLICT (gimnasio_id) DO NOTHING"),
        {"g": tenant_id},
    )


def _rangos_factus(ambiente: str, cred: Dict[str, str]) -> List[RangoFactusDto]:
    base = URL_PRODUCCION if ambiente == "produccion" else URL_SANDBOX
    with httpx.Client(timeout=settings.FACTUS_TIMEOUT_SEGUNDOS, transport=TRANSPORTE) as c:
        r = c.post(f"{base}/oauth/token", data={"grant_type": "password", **cred}, headers={"Accept": "application/json"})
        if r.status_code != 200:
            raise AppException(
                f"Factus no aceptó las credenciales ({r.status_code}). Revísalas en la cuenta de Factus del gimnasio.",
                status_code=422, codigo="FACTUS_CREDENCIALES_INVALIDAS",
            )
        token = r.json().get("access_token")
        r = c.get(f"{base}/v2/numbering-ranges", headers={"Authorization": f"Bearer {token}", "Accept": "application/json"})
        if r.status_code >= 400:
            raise AppException(f"Factus no devolvió los rangos de numeración ({r.status_code}).", status_code=502, codigo="FACTUS_NO_DISPONIBLE")
        datos = r.json().get("data", [])
        if isinstance(datos, dict):
            datos = datos.get("data", [])
    rangos = []
    for d in datos or []:
        if not isinstance(d, dict) or d.get("id") is None:
            continue
        rangos.append(RangoFactusDto(
            id=int(d["id"]), documento=d.get("document"), prefijo=d.get("prefix"),
            desde=_entero(d.get("from")), hasta=_entero(d.get("to")), actual=_entero(d.get("current")),
            resolucion=d.get("resolution_number"), vence=d.get("end_date"),
            activo=bool(d.get("is_active")) if d.get("is_active") is not None else None,
        ))
    return rangos


def _entero(v: Any) -> Optional[int]:
    try:
        return int(v) if v is not None else None
    except (TypeError, ValueError):
        return None


def _credenciales(f: Dict[str, Any], tenant_id: str) -> Dict[str, str]:
    try:
        return {
            "client_id": descifrar(f["cred_client_id"], tenant_id),
            "client_secret": descifrar(f["cred_client_secret"], tenant_id),
            "username": descifrar(f["cred_username"], tenant_id),
            "password": descifrar(f["cred_password"], tenant_id),
        }
    except CifradoNoDisponible as exc:
        raise AppException(str(exc), status_code=500, codigo="CIFRADO_NO_DISPONIBLE")


@router.get("", response_model=FacturacionGymDto, summary="Estado de la facturación electrónica del gimnasio (sin secretos)")
def obtener(gym_id: str, db: Session = Depends(get_db), current_user: UsuarioInterno = Depends(get_current_admin_user)):
    tenant_id = _tenant_id(db, gym_id)
    return _dto(_fila(db, tenant_id), tenant_id)


@router.put("/credenciales", response_model=FacturacionGymDto, summary="Cargar las credenciales de Factus (solo escritura)")
def guardar_credenciales(
    gym_id: str, data: CredencialesFactusRequest, db: Session = Depends(get_db),
    current_user: UsuarioInterno = Depends(get_current_admin_user),
):
    tenant_id = _tenant_id(db, gym_id)
    try:
        valores = {k: cifrar(v.strip(), tenant_id) for k, v in data.model_dump().items()}
    except CifradoNoDisponible as exc:
        raise AppException(str(exc), status_code=500, codigo="CIFRADO_NO_DISPONIBLE")
    _asegurar_fila(db, tenant_id)
    db.execute(
        text("""
            UPDATE platform.facturacion_config
            SET cred_client_id = :client_id, cred_client_secret = :client_secret, cred_username = :username,
                cred_password = :password, conexion_verificada_en = NULL, conexion_error = NULL, habilitada = false,
                updated_at = now()
            WHERE gimnasio_id = :g
        """),
        {**valores, "g": tenant_id},
    )
    AuditRepository(db).record_action(
        actor_id=current_user.id, actor_nombre=current_user.nombre, accion="FACTUS_CREDENCIALES_CARGADAS",
        entidad="facturacion_config", entidad_id=tenant_id, gimnasio_id=gym_id,
        detalle={"usuario": _enmascarar(data.username)}, commit=False,
    )
    db.commit()
    return _dto(_fila(db, tenant_id), tenant_id)


@router.post("/probar-conexion", response_model=ProbarConexionResponse, summary="Probar la conexión con Factus y traer los rangos")
def probar_conexion(gym_id: str, db: Session = Depends(get_db), current_user: UsuarioInterno = Depends(get_current_admin_user)):
    tenant_id = _tenant_id(db, gym_id)
    f = _fila(db, tenant_id)
    if not f or "CREDENCIALES" in _faltantes(f):
        raise BusinessRuleException("Primero carga las credenciales de Factus.", codigo="SIN_CREDENCIALES")
    try:
        rangos = _rangos_factus(f["ambiente"], _credenciales(f, tenant_id))
    except AppException as exc:
        db.execute(
            text("UPDATE platform.facturacion_config SET conexion_verificada_en = NULL, conexion_error = :e, habilitada = false WHERE gimnasio_id = :g"),
            {"e": exc.message[:500], "g": tenant_id},
        )
        db.commit()
        return ProbarConexionResponse(ok=False, mensaje=exc.message)
    except httpx.HTTPError:
        db.execute(
            text("UPDATE platform.facturacion_config SET conexion_error = 'Factus no respondió' WHERE gimnasio_id = :g"),
            {"g": tenant_id},
        )
        db.commit()
        return ProbarConexionResponse(ok=False, mensaje="Factus no respondió a tiempo. Inténtalo de nuevo.")
    db.execute(
        text("UPDATE platform.facturacion_config SET conexion_verificada_en = now(), conexion_error = NULL WHERE gimnasio_id = :g"),
        {"g": tenant_id},
    )
    _copiar_rango(db, tenant_id, f.get("rango_factura_id"), rangos)
    AuditRepository(db).record_action(
        actor_id=current_user.id, actor_nombre=current_user.nombre, accion="FACTUS_CONEXION_PROBADA",
        entidad="facturacion_config", entidad_id=tenant_id, gimnasio_id=gym_id, detalle={"rangos": len(rangos)}, commit=False,
    )
    db.commit()
    return ProbarConexionResponse(ok=True, mensaje=f"Conexión correcta. Factus devolvió {len(rangos)} rango(s).", rangos=rangos)


def _copiar_rango(db: Session, tenant_id: str, rango_id: Optional[int], rangos: List[RangoFactusDto]) -> None:
    """El rango de facturas elegido alimenta la alerta de resolución o rango por vencer en el gimnasio."""
    r = next((x for x in rangos if x.id == rango_id), None)
    if r is None:
        return
    vence = None
    if r.vence:
        try:
            vence = date.fromisoformat(str(r.vence)[:10])
        except ValueError:
            vence = None
    db.execute(
        text("""
            UPDATE platform.facturacion_config
            SET rango_prefijo = :p, rango_desde = :d, rango_hasta = :h,
                rango_actual = GREATEST(COALESCE(rango_actual, 0), COALESCE(:a, 0)),
                resolucion_numero = :res, resolucion_vence = :v
            WHERE gimnasio_id = :g
        """),
        {"p": r.prefijo, "d": r.desde, "h": r.hasta, "a": r.actual, "res": r.resolucion, "v": vence, "g": tenant_id},
    )


@router.put("", response_model=FacturacionGymDto, summary="Ambiente, NIT, rangos y habilitación")
def actualizar(
    gym_id: str, data: ActualizarFacturacionRequest, db: Session = Depends(get_db),
    current_user: UsuarioInterno = Depends(get_current_admin_user),
):
    tenant_id = _tenant_id(db, gym_id)
    _asegurar_fila(db, tenant_id)
    antes = _fila(db, tenant_id)
    cambio_rango = (data.rango_factura_id != antes["rango_factura_id"]) or (data.ambiente != antes["ambiente"])
    db.execute(
        text("""
            UPDATE platform.facturacion_config
            SET ambiente = :ambiente, nit = :nit, dv = :dv, razon_social = :razon,
                rango_factura_id = :rf, rango_nota_credito_id = :rnc,
                conexion_verificada_en = CASE WHEN ambiente <> :ambiente THEN NULL ELSE conexion_verificada_en END,
                updated_at = now()
            WHERE gimnasio_id = :g
        """),
        {"ambiente": data.ambiente, "nit": data.nit, "dv": data.dv, "razon": data.razon_social,
         "rf": data.rango_factura_id, "rnc": data.rango_nota_credito_id, "g": tenant_id},
    )
    despues = _fila(db, tenant_id)
    if data.habilitada and _faltantes(despues):
        db.rollback()
        raise BusinessRuleException(
            "No se puede habilitar todavía: " + ", ".join(_faltantes(despues)).lower().replace("_", " ") + ".",
            details={"faltantes": _faltantes(despues)}, codigo="FACTURACION_INCOMPLETA",
        )
    if cambio_rango and data.rango_factura_id and despues["conexion_verificada_en"]:
        try:
            _copiar_rango(db, tenant_id, data.rango_factura_id, _rangos_factus(data.ambiente, _credenciales(despues, tenant_id)))
        except (AppException, httpx.HTTPError):
            pass  # el rango se copia en la próxima "Probar conexión"
    db.execute(
        text("UPDATE platform.facturacion_config SET habilitada = :h WHERE gimnasio_id = :g"),
        {"h": data.habilitada, "g": tenant_id},
    )
    AuditRepository(db).record_action(
        actor_id=current_user.id, actor_nombre=current_user.nombre,
        accion="FACTURACION_HABILITADA" if data.habilitada and not antes["habilitada"] else "FACTURACION_ACTUALIZADA",
        entidad="facturacion_config", entidad_id=tenant_id, gimnasio_id=gym_id,
        detalle={**data.model_dump(), "habilitada_antes": antes["habilitada"]}, commit=False,
    )
    db.commit()
    return _dto(_fila(db, tenant_id), tenant_id)
