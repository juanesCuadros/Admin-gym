from datetime import date
from typing import Annotated, Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Body, Depends, Header, Path, Query, status
from pydantic import BaseModel, EmailStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_session
from app.core.dependencies import (
    AuthenticatedStaff,
    get_current_staff,
    require_permission,
    require_role,
    staff_tiene_permiso,
)
from app.modules.facturacion.schemas import (
    ActualizarFacturacionGymRequest,
    CorregirClienteRequest,
    EstadoFacturacionDto,
    FacturaDetalleDto,
    FacturarDespuesRequest,
    FacturaResumenDto,
    FacturasPaginadasDto,
    NotaCreditoDto,
)
from app.modules.facturacion.service import FacturacionService, _error
from app.modules.facturacion.transmision import reabrir_para_reintento, transmitir_con_espera

router = APIRouter(prefix="/facturacion", tags=["18. Facturación electrónica"])

Sesion = Annotated[AsyncSession, Depends(get_db_session)]
ClaveIdempotencia = Annotated[str, Header(alias="X-Idempotency-Key", min_length=8, max_length=128)]


@router.get("/estado", response_model=EstadoFacturacionDto, summary="Estado de la facturación del gimnasio (sin credenciales)")
async def estado(staff: Annotated[AuthenticatedStaff, Depends(get_current_staff)], session: Sesion):
    """Lo consulta caja para saber si ofrece "Factura electrónica" y por qué no, si no puede."""
    return await FacturacionService.estado(session, staff.gimnasio_id)


@router.put("/config", response_model=EstadoFacturacionDto, summary="IVA por tipo de ítem y código DIAN de cada medio (solo el Jefe)")
async def actualizar_config(
    data: ActualizarFacturacionGymRequest,
    staff: Annotated[AuthenticatedStaff, Depends(require_role("jefe"))],
    session: Sesion,
):
    return await FacturacionService.actualizar_config_gym(session, staff.gimnasio_id, staff.id, staff.nombre, data)


@router.get("/facturas", response_model=FacturasPaginadasDto, summary="Facturas electrónicas del gimnasio")
async def listar(
    staff: Annotated[AuthenticatedStaff, Depends(require_permission("facturacion", "leer"))],
    session: Sesion,
    estado: Optional[Literal["pendiente", "en_transmision", "aceptada", "rechazada", "cancelada"]] = None,
    desde: Optional[date] = None,
    hasta: Optional[date] = None,
    q: Optional[str] = Query(None, max_length=60),
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
):
    if desde and hasta and hasta < desde:
        raise _error("RANGO_FECHAS_INVALIDO", "La fecha final es anterior a la inicial.")
    return await FacturacionService.listar(session, staff.gimnasio_id, estado, desde, hasta, q, limit, offset)


@router.get("/facturas/{factura_id}", response_model=FacturaDetalleDto, summary="Detalle de una factura y su nota crédito")
async def detalle(
    factura_id: Annotated[UUID, Path()],
    staff: Annotated[AuthenticatedStaff, Depends(require_permission("facturacion", "leer"))],
    session: Sesion,
):
    return await FacturacionService.detalle(session, staff.gimnasio_id, factura_id)


@router.post(
    "/facturas", response_model=FacturaResumenDto, status_code=status.HTTP_201_CREATED,
    summary="Facturar un cobro ya hecho, el mismo día",
)
async def facturar_despues(
    data: FacturarDespuesRequest,
    clave: ClaveIdempotencia,
    staff: Annotated[AuthenticatedStaff, Depends(require_permission("facturacion", "crear"))],
    session: Sesion,
):
    return await FacturacionService.facturar_despues(
        session, staff.gimnasio_id, staff.id, staff.nombre, clave.strip(),
        data.venta_id, data.pago_membresia_id, data.cliente.model_dump(mode="json"),
    )


@router.post("/facturas/{factura_id}/transmitir", response_model=FacturaResumenDto, summary="Transmitir ahora a la DIAN")
async def transmitir(
    factura_id: Annotated[UUID, Path()],
    clave: ClaveIdempotencia,
    staff: Annotated[AuthenticatedStaff, Depends(get_current_staff)],
    session: Sesion,
):
    """
    Lo llama caja justo después de cobrar, y es el botón "Reintentar" de la pantalla de facturas. Espera a Factus
    hasta ~15 s. Si otro proceso ya la está transmitiendo responde `en_transmision`. Si ya está aceptada devuelve
    lo mismo. Un reintento manual (permiso `facturacion:crear`) devuelve a la cola una factura rechazada.
    """
    puede_caja = await staff_tiene_permiso(session, staff, "caja", "crear")
    puede_facturar = await staff_tiene_permiso(session, staff, "facturacion", "crear")
    if not (puede_caja or puede_facturar):
        raise _error("PERMISO_DENEGADO", "No tienes permiso para hacer esta acción. Pídeselo al Jefe del gimnasio.", status.HTTP_403_FORBIDDEN)
    if puede_facturar:
        await reabrir_para_reintento(staff.gimnasio_id, factura_id)
    return await transmitir_con_espera(staff.gimnasio_id, factura_id)


@router.patch("/facturas/{factura_id}/cliente", response_model=FacturaResumenDto, summary="Corregir el comprador de una factura no aceptada")
async def corregir_cliente(
    factura_id: Annotated[UUID, Path()],
    data: CorregirClienteRequest,
    staff: Annotated[AuthenticatedStaff, Depends(require_permission("facturacion", "editar"))],
    session: Sesion,
):
    return await FacturacionService.corregir_cliente(
        session, staff.gimnasio_id, staff.id, staff.nombre, factura_id, data.cliente.model_dump(mode="json")
    )


class EnviarCorreoRequest(BaseModel):
    correo: Optional[EmailStr] = None


@router.post("/facturas/{factura_id}/enviar-correo", summary="Reenviar la factura al correo del cliente (vía Factus)")
async def enviar_correo(
    factura_id: Annotated[UUID, Path()],
    staff: Annotated[AuthenticatedStaff, Depends(require_permission("facturacion", "crear"))],
    session: Sesion,
    data: EnviarCorreoRequest = Body(default_factory=EnviarCorreoRequest),
):
    destino = await FacturacionService.enviar_correo(session, staff.gimnasio_id, factura_id, data.correo)
    return {"mensaje": f"Factura enviada a {destino}"}


@router.post("/notas-credito/{nota_id}/transmitir", response_model=NotaCreditoDto, summary="Transmitir ahora una nota crédito")
async def transmitir_nota(
    nota_id: Annotated[UUID, Path()],
    clave: ClaveIdempotencia,
    staff: Annotated[AuthenticatedStaff, Depends(require_permission("facturacion", "crear"))],
    session: Sesion,
):
    await reabrir_para_reintento(staff.gimnasio_id, nota_id, tabla="notas_credito_electronicas")
    return await FacturacionService.transmitir_nota(staff.gimnasio_id, nota_id)
