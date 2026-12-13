from typing import Annotated, List
from uuid import UUID

from fastapi import APIRouter, Depends, Path, Response, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_session
from app.core.dependencies import (
    AuthenticatedDeportista,
    AuthenticatedStaff,
    get_current_deportista,
    get_current_staff,
    require_permission,
)
from app.modules.llaves_pago.schemas import GuardarLlaveRequest, LlavePagoDto, LlavesPortalDto
from app.modules.llaves_pago.service import LlavesPagoService
from app.modules.my_gym.service import MAX_BYTES_IMAGEN

router = APIRouter(prefix="/pagos", tags=["19. Llaves de pago del gimnasio"])
Sesion = Annotated[AsyncSession, Depends(get_db_session)]
Editor = Annotated[AuthenticatedStaff, Depends(require_permission("configuracion", "editar"))]


@router.get("/llaves", response_model=List[LlavePagoDto], summary="Llaves de pago del gimnasio (caja y configuración)")
async def listar(staff: Annotated[AuthenticatedStaff, Depends(get_current_staff)], session: Sesion):
    """Cualquier persona del personal las ve: se muestran al cobrar."""
    return await LlavesPagoService.listar(session, staff.gimnasio_id)


@router.post("/llaves", response_model=LlavePagoDto, status_code=status.HTTP_201_CREATED, summary="Agregar una llave de pago")
async def crear(data: GuardarLlaveRequest, staff: Editor, session: Sesion):
    return await LlavesPagoService.guardar(session, staff.gimnasio_id, staff.id, staff.nombre, data)


@router.put("/llaves/{llave_id}", response_model=LlavePagoDto, summary="Editar una llave de pago")
async def editar(llave_id: Annotated[UUID, Path()], data: GuardarLlaveRequest, staff: Editor, session: Sesion):
    return await LlavesPagoService.guardar(session, staff.gimnasio_id, staff.id, staff.nombre, data, llave_id)


@router.delete("/llaves/{llave_id}", status_code=status.HTTP_204_NO_CONTENT, summary="Quitar una llave de pago")
async def eliminar(llave_id: Annotated[UUID, Path()], staff: Editor, session: Sesion):
    await LlavesPagoService.eliminar(session, staff.gimnasio_id, staff.id, staff.nombre, llave_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/llaves/{llave_id}/qr", response_model=LlavePagoDto, summary="Subir el QR de la llave (PNG, JPG o WEBP)")
async def subir_qr(llave_id: Annotated[UUID, Path()], archivo: UploadFile, staff: Editor, session: Sesion):
    contenido = await archivo.read(MAX_BYTES_IMAGEN + 1)
    return await LlavesPagoService.subir_qr(session, staff.gimnasio_id, staff.id, staff.nombre, llave_id, contenido)


@router.delete("/llaves/{llave_id}/qr", response_model=LlavePagoDto, summary="Quitar el QR de la llave")
async def quitar_qr(llave_id: Annotated[UUID, Path()], staff: Editor, session: Sesion):
    return await LlavesPagoService.quitar_qr(session, staff.gimnasio_id, staff.id, staff.nombre, llave_id)


@router.get("/llaves/{llave_id}/qr", summary="Imagen del QR (pública, sin datos personales)")
async def qr(llave_id: Annotated[UUID, Path()], session: Sesion):
    contenido, media = await LlavesPagoService.qr_publico(session, llave_id)
    return Response(
        content=contenido, media_type=media,
        headers={"Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff"},
    )


@router.get("/llaves-portal", response_model=LlavesPortalDto, summary="Llaves activas del gimnasio del socio (portal y app)")
async def llaves_portal(dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)], session: Sesion):
    return await LlavesPagoService.para_portal(session, dep.gimnasio_id, dep.gimnasio_nombre)
