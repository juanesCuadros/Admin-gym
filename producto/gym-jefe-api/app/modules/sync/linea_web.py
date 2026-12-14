"""
Facturación, llaves de pago y alertas en GymDesk Escritorio (contrato: docs/PLAN-LINEA-WEB-2026-12.md §5.1).

- `factura_de_operacion`: la usan los tipos `venta`, `membresia_renovar` y `membresia_vender` de `/sync/push`
  cuando la estación manda `factura`. El dinero cobrado nunca se rechaza: si la factura no se puede emitir,
  el cobro queda igual y la operación queda por revisar con `FACTURA_NO_EMITIDA`.
- `filas_facturacion`: completa la fila `facturacion` de la descarga (lo que falta y si está activa), sin
  credenciales.
- Endpoints de estación: estado y transmisión de una factura, alertas y "marcar atendida".
"""
from typing import Annotated, Any, Dict, List, Optional, Tuple
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Path, Response, status
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_session
from app.modules.alertas.schemas import AlertasResponse
from app.modules.alertas.service import AlertasService
from app.modules.facturacion.mapeo import NoFacturable
from app.modules.facturacion.schemas import ClienteFacturaDto, FacturaResumenDto
from app.modules.facturacion.service import FacturacionService
from app.modules.facturacion.transmision import transmitir_con_espera
from app.modules.sync.dependencias import EstacionOperativa
from app.modules.sync.push import Contexto, Revision


# ---------------------------------------------------------------------------
# Envío (push)
# ---------------------------------------------------------------------------
async def factura_de_operacion(
    ctx: Contexto, staff: dict, solicitud: Optional[Dict[str, Any]], entidad: str,
    *, venta_id: Optional[UUID] = None, pago_membresia_id: Optional[UUID] = None,
) -> Tuple[Dict[str, Any], Optional[Revision]]:
    """Devuelve (campos extra para `datos`, revisión si la factura no se pudo emitir)."""
    if solicitud is None:
        return {}, None
    entidad_id = str(venta_id or pago_membresia_id)

    def revision(codigo: str, mensaje: str) -> Revision:
        return Revision(
            entidad=entidad, entidad_id=entidad_id, motivo_codigo="FACTURA_NO_EMITIDA",
            motivo=f"El cliente pidió factura electrónica en la estación {ctx.estacion.nombre} y no se pudo emitir: {mensaje}",
            detalle={"motivo_factura": codigo, "cliente": solicitud.get("cliente") if isinstance(solicitud, dict) else None},
        )

    try:
        datos = solicitud.get("cliente") if isinstance(solicitud, dict) else None
        if not datos:
            raise ValueError("sin cliente")
        cliente = ClienteFacturaDto(**datos).model_dump(mode="json")
    except (ValidationError, ValueError, TypeError):
        return {}, revision("CLIENTE_FACTURA_INVALIDO", "los datos del comprador están incompletos o no son válidos.")
    try:
        async with ctx.session.begin_nested():
            factura = await FacturacionService.crear_para_cobro(
                ctx.session, ctx.estacion.gimnasio_id, venta_id=venta_id, pago_membresia_id=pago_membresia_id,
                cliente=cliente, staff_id=staff["id"], staff_nombre=staff["nombre"], origen="estacion",
                estacion_id=ctx.estacion.id,
            )
    except NoFacturable as exc:
        codigo = exc.codigo if exc.codigo in ("IVA_NO_CONFIGURADO", "MEDIO_SIN_CODIGO_DIAN") else "FACTURACION_INACTIVA"
        return {}, revision(codigo, exc.mensaje)
    return {"factura_id": str(factura.id), "factura_estado": factura.estado}, None


# ---------------------------------------------------------------------------
# Descarga (pull)
# ---------------------------------------------------------------------------
COLUMNAS_FACTURACION = """
    id, habilitada, ambiente, nit, razon_social, impuestos, medios_dian,
    (cred_client_id IS NOT NULL AND cred_client_secret IS NOT NULL AND cred_username IS NOT NULL
     AND cred_password IS NOT NULL) AS _cred, conexion_verificada_en IS NOT NULL AS _conexion,
    rango_factura_id IS NOT NULL AS _rango_f, rango_nota_credito_id IS NOT NULL AS _rango_nc
"""


async def filas_facturacion(session: AsyncSession, gym_id: UUID, filas: List[dict]) -> None:
    """Calcula `faltantes` y `activa` con la misma regla de la web y quita las columnas auxiliares."""
    if not filas:
        return
    metodos = await FacturacionService._metodos_pago(session, gym_id)
    for f in filas:
        cfg = {
            "habilitada": f.pop("habilitada"),
            "cred_client_id": f["_cred"], "cred_client_secret": f["_cred"], "cred_username": f["_cred"],
            "cred_password": f.pop("_cred"),
            "conexion_verificada_en": f.pop("_conexion"),
            "rango_factura_id": f.pop("_rango_f"), "rango_nota_credito_id": f.pop("_rango_nc"),
            "medios_dian": f.get("medios_dian") or {},
        }
        faltantes = FacturacionService.faltantes(cfg, metodos)
        f["faltantes"] = [x.model_dump() for x in faltantes]
        f["activa"] = not faltantes
        impuestos = f.get("impuestos") or {}
        f["impuestos"] = {t: impuestos.get(t) for t in ("membresia", "pase", "producto")}


# ---------------------------------------------------------------------------
# Endpoints de estación
# ---------------------------------------------------------------------------
router = APIRouter(prefix="/sync", tags=["17. Sincronización de escritorio"])
Sesion = Annotated[AsyncSession, Depends(get_db_session)]


@router.get("/facturas/{factura_id}", response_model=FacturaResumenDto, summary="Estado de una factura (con red)")
async def factura(factura_id: Annotated[UUID, Path()], estacion: EstacionOperativa, session: Sesion):
    return await FacturacionService.resumen(session, estacion.gimnasio_id, factura_id)


@router.post("/facturas/{factura_id}/transmitir", response_model=FacturaResumenDto, summary="Transmitir ahora una factura de la estación")
async def transmitir(
    factura_id: Annotated[UUID, Path()],
    estacion: EstacionOperativa,
    clave: Annotated[str, Header(alias="X-Idempotency-Key", min_length=8, max_length=128)],
):
    return await transmitir_con_espera(estacion.gimnasio_id, factura_id)


@router.get("/alertas", response_model=AlertasResponse, summary="Alertas del gimnasio; la estación filtra con la matriz de permisos")
async def alertas(estacion: EstacionOperativa, session: Sesion):
    return AlertasService.respuesta(await AlertasService.calcular(session, estacion.gimnasio_id))


class AtenderDesdeEstacionRequest(BaseModel):
    clave: str = Field(..., min_length=3, max_length=200)
    staff_id: UUID
    nota: Optional[str] = Field(None, max_length=500)


@router.post("/alertas/atender", status_code=status.HTTP_204_NO_CONTENT, summary="Marcar atendida una alerta desde la estación")
async def atender(data: AtenderDesdeEstacionRequest, estacion: EstacionOperativa, session: Sesion):
    gym_id = estacion.gimnasio_id
    staff = (await session.execute(
        text("SELECT id, nombre, rol, activo, deleted_at FROM platform.staff WHERE id = :id AND gimnasio_id = :g"),
        {"id": data.staff_id, "g": gym_id},
    )).mappings().first()

    async def puede(sub: str, acc: str) -> bool:
        if staff is None or not staff["activo"] or staff["deleted_at"] is not None:
            return False
        if staff["rol"] == "jefe":
            return True
        if sub == "jefe":
            return False
        columna = {"leer": "puede_leer", "editar": "puede_editar"}.get(acc, "puede_editar")
        res = await session.execute(
            text(f"SELECT {columna} FROM platform.permisos_rol WHERE gimnasio_id = :g AND rol = :r AND submodulo = :s"),
            {"g": gym_id, "r": staff["rol"], "s": sub},
        )
        return bool(res.scalar_one_or_none())

    await AlertasService.atender(
        session, gym_id, data.clave, data.nota, data.staff_id, staff["nombre"] if staff else "Desconocido", puede,
        estacion_id=estacion.id,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
