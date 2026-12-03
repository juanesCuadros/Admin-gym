from typing import Annotated, Optional

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_session
from app.core.dependencies import AuthenticatedStaff, get_current_staff, staff_tiene_permiso
from app.modules.alertas.schemas import AlertasResponse, AtenderAlertaRequest
from app.modules.alertas.service import AlertasService

router = APIRouter(prefix="/alertas", tags=["20. Alertas internas"])
Sesion = Annotated[AsyncSession, Depends(get_db_session)]
Staff = Annotated[AuthenticatedStaff, Depends(get_current_staff)]


async def _visibles(session: AsyncSession, staff: AuthenticatedStaff, incluir_atendidas: bool):
    alertas = await AlertasService.calcular(session, staff.gimnasio_id, incluir_atendidas)
    cache: dict = {}

    async def puede(sub: str, acc: str) -> bool:
        if sub == "jefe":
            return staff.rol == "jefe"
        if (sub, acc) not in cache:
            cache[(sub, acc)] = await staff_tiene_permiso(session, staff, sub, acc)
        return cache[(sub, acc)]

    return [a for a in alertas if await puede(a.permiso_requerido.submodulo, a.permiso_requerido.accion)], puede


@router.get("", response_model=AlertasResponse, summary="Alertas que quien consulta puede ver")
async def listar(
    staff: Staff, session: Sesion,
    tipo: Optional[str] = Query(None, max_length=40),
    incluir_atendidas: bool = False,
):
    visibles, _ = await _visibles(session, staff, incluir_atendidas)
    if tipo:
        visibles = [a for a in visibles if a.tipo == tipo]
    return AlertasService.respuesta(visibles)


@router.get("/resumen", response_model=AlertasResponse, summary="Conteo de alertas sin atender (para la campana)")
async def resumen(staff: Staff, session: Sesion):
    visibles, _ = await _visibles(session, staff, False)
    r = AlertasService.respuesta(visibles)
    r.items = []
    return r


@router.post("/atender", status_code=status.HTTP_204_NO_CONTENT, summary="Marcar una alerta como atendida")
async def atender(data: AtenderAlertaRequest, staff: Staff, session: Sesion):
    _, puede = await _visibles(session, staff, True)
    await AlertasService.atender(session, staff.gimnasio_id, data.clave, data.nota, staff.id, staff.nombre, puede)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
