from datetime import date
from typing import Annotated, Dict, Literal, Optional
from uuid import UUID
from fastapi import APIRouter, Depends, Header, Path, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import (
    AuthenticatedStaff,
    get_db_session,
    require_permission,
    require_role,
)
from app.modules.caja.schemas import (
    AbrirTurnoRequest,
    AnularPagoMembresiaRequest,
    AnularVentaRequest,
    CerrarTurnoAjenoRequest,
    CerrarTurnoRequest,
    CierreForzadoRequest,
    EgresoResponseDto,
    HistorialMovimientosTurnoResponse,
    ListadoTurnosResponse,
    RevisarTurnoRequest,
    PagoMembresiaResponseDto,
    PreciosPasesResponse,
    RegistrarEgresoRequest,
    RegistrarPagoMembresiaRequest,
    RegistrarVentaRequest,
    TurnoResumenDto,
    VentaResponseDto,
)
from app.modules.caja.service import CajaService
from app.modules.facturacion.service import FacturacionService

router = APIRouter(prefix="/caja", tags=["03. Caja y Turnos"])

# Contrato 1.5 / ALCANCE C-03: el mismo header de ventas y pagos. Aquí es opcional para no romper clientes viejos;
# la web lo manda siempre. Con la misma clave, el reintento devuelve el resultado original y no duplica nada.
ClaveIdempotencia = Annotated[
    Optional[str],
    Header(
        alias="X-Idempotency-Key",
        description="UUID o string único por operación para que un doble envío no la repita",
        min_length=8,
        max_length=128,
    ),
]


# =============================================================================
# 1. GESTIÓN DE TURNOS DE CAJA (RF-08, RF-09, RF-10)
# =============================================================================

@router.post(
    "/turnos/abrir",
    response_model=TurnoResumenDto,
    status_code=status.HTTP_201_CREATED,
    summary="Abrir turno de caja para el recepcionista logueado (RF-08)"
)
async def abrir_turno(
    data: AbrirTurnoRequest,
    x_idempotency_key: ClaveIdempotencia = None,
    *,
    current_staff: Annotated[AuthenticatedStaff, Depends(require_permission("caja", "crear"))],
    session: Annotated[AsyncSession, Depends(get_db_session)]
):
    """
    Inicia un nuevo turno de caja fijando la base inicial en efectivo.
    Restringe a un único turno abierto simultáneo por staff.
    """
    return await CajaService.abrir_turno(
        session=session,
        gym_id=current_staff.gimnasio_id,
        staff_id=current_staff.id,
        staff_nombre=current_staff.nombre,
        data=data,
        idempotency_key=x_idempotency_key,
    )


@router.get(
    "/turnos",
    response_model=ListadoTurnosResponse,
    summary="Historial de turnos con su arqueo y descuadre (RF-10, RF-13)"
)
async def listar_turnos(
    current_staff: Annotated[AuthenticatedStaff, Depends(require_permission("caja", "leer"))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
    desde: date = Query(..., description="Primer día, por la apertura del turno (YYYY-MM-DD, Bogotá)"),
    hasta: date = Query(..., description="Último día, incluido (YYYY-MM-DD, Bogotá)"),
    estado: Literal["abierto", "cerrado"] = Query("cerrado"),
    staff_id: Optional[UUID] = Query(None, description="Solo los turnos abiertos por esta persona"),
    con_descuadre: bool = Query(False, description="Solo los turnos con diferencia distinta de cero"),
    pagina: int = Query(1, ge=1),
    limite: int = Query(20, ge=1, le=100),
):
    return await CajaService.listar_turnos(
        session=session,
        gym_id=current_staff.gimnasio_id,
        staff_actual_id=current_staff.staff_id,
        desde=desde,
        hasta=hasta,
        estado=estado,
        staff_id=staff_id,
        con_descuadre=con_descuadre,
        pagina=pagina,
        limite=limite,
    )


@router.post(
    "/turnos/{turno_id}/revision",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="El Jefe revisa un descuadre y deja una nota (RF-10 CA2)"
)
async def revisar_turno(
    turno_id: Annotated[UUID, Path(description="Turno revisado")],
    data: RevisarTurnoRequest,
    current_staff: Annotated[AuthenticatedStaff, Depends(require_role("jefe"))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    await CajaService.revisar_turno(
        session=session,
        gym_id=current_staff.gimnasio_id,
        staff_id=current_staff.staff_id,
        staff_nombre=current_staff.nombre,
        turno_id=turno_id,
        nota=data.nota,
    )


@router.get(
    "/turnos/actual",
    response_model=TurnoResumenDto,
    summary="Consultar resumen y arqueo en vivo del turno actual (RF-09, RF-10)"
)
async def obtener_turno_actual(
    current_staff: Annotated[AuthenticatedStaff, Depends(require_permission("caja", "leer"))],
    session: Annotated[AsyncSession, Depends(get_db_session)]
):
    """
    Devuelve las cifras acumuladas en tiempo real para el turno abierto del staff:
    base inicial, ventas (efectivo/otro), renovaciones de membresía, egresos y devoluciones.
    """
    return await CajaService.obtener_turno_actual(
        session=session,
        gym_id=current_staff.gimnasio_id,
        staff_id=current_staff.id
    )


@router.post(
    "/turnos/cerrar",
    response_model=TurnoResumenDto,
    summary="Cierre ordinario de turno con arqueo de efectivo físico (RF-10)"
)
async def cerrar_turno(
    data: CerrarTurnoRequest,
    x_idempotency_key: ClaveIdempotencia = None,
    *,
    current_staff: Annotated[AuthenticatedStaff, Depends(require_permission("caja", "crear"))],
    session: Annotated[AsyncSession, Depends(get_db_session)]
):
    """
    Cierra el turno abierto del cajero calculando el total esperado y la diferencia
    frente al efectivo contado real. Permite cierre con descuadre auditado.
    """
    return await CajaService.cerrar_turno(
        session=session,
        gym_id=current_staff.gimnasio_id,
        staff_id=current_staff.id,
        actor_nombre=current_staff.nombre,
        data=data,
        idempotency_key=x_idempotency_key,
    )


@router.post(
    "/turnos/{turno_id}/cerrar-ajeno",
    response_model=TurnoResumenDto,
    summary="Cierre de turno ajeno con atribución de descuadre (GW-RF-08, Contrato 1.1)"
)
async def cerrar_turno_ajeno(
    turno_id: Annotated[UUID, Path(description="UUID del turno ajeno a cerrar")],
    data: CerrarTurnoAjenoRequest,
    x_idempotency_key: ClaveIdempotencia = None,
    *,
    current_staff: Annotated[AuthenticatedStaff, Depends(require_permission("caja", "crear"))],
    session: Annotated[AsyncSession, Depends(get_db_session)]
):
    """
    Permite a un recepcionista cerrar el turno abierto por otro compañero antes de abrir el propio.
    El descuadre queda atribuido a quien abrió el turno.
    """
    return await CajaService.cerrar_turno_ajeno(
        session=session,
        gym_id=current_staff.gimnasio_id,
        turno_id=turno_id,
        actor_id=current_staff.id,
        actor_nombre=current_staff.nombre,
        data=data,
        idempotency_key=x_idempotency_key,
    )


@router.post(
    "/turnos/{turno_id}/cierre-forzado",
    response_model=TurnoResumenDto,
    summary="Cierre forzado de turno por el Jefe / Administrador (RF-10, RF-39)"
)
async def cerrar_turno_forzado(
    turno_id: Annotated[UUID, Path(description="UUID del turno a forzar cierre")],
    data: CierreForzadoRequest,
    x_idempotency_key: ClaveIdempotencia = None,
    *,
    current_staff: Annotated[AuthenticatedStaff, Depends(require_role("jefe"))],
    session: Annotated[AsyncSession, Depends(get_db_session)]
):
    """
    Permite al Jefe forzar el cierre de un turno de cualquier recepcionista con justificación
    obligatoria. Reutiliza el método del servicio que también invoca el Módulo de Personal.
    """
    return await CajaService.cerrar_turno_forzado(
        session=session,
        gym_id=current_staff.gimnasio_id,
        turno_id=turno_id,
        actor_id=current_staff.id,
        actor_nombre=current_staff.nombre,
        motivo=data.motivo,
        efectivo_contado=data.efectivo_contado,
        idempotency_key=x_idempotency_key,
    )


@router.get(
    "/turnos/{turno_id}/movimientos",
    response_model=HistorialMovimientosTurnoResponse,
    summary="Historial cronológico de movimientos del turno (RF-13)"
)
async def obtener_movimientos_turno(
    turno_id: Annotated[UUID, Path(description="UUID del turno a consultar")],
    current_staff: Annotated[AuthenticatedStaff, Depends(require_permission("caja", "leer"))],
    session: Annotated[AsyncSession, Depends(get_db_session)]
):
    """
    Retorna la lista consolidada de transacciones del turno (ventas, membresías, egresos, devoluciones)
    ordenadas cronológicamente en orden descendente.
    """
    return await CajaService.obtener_movimientos_turno(
        session=session,
        gym_id=current_staff.gimnasio_id,
        turno_id=turno_id
    )


# =============================================================================
# 2. PUNTO DE VENTA (POS) Y KARDEX (RF-11, RF-12)
# =============================================================================

@router.get(
    "/precios-pases",
    response_model=PreciosPasesResponse,
    summary="Precio configurado del pase de día y del pase de clase (null = se escribe al cobrar)"
)
async def obtener_precios_pases(
    current_staff: Annotated[AuthenticatedStaff, Depends(require_permission("caja", "leer"))],
    session: Annotated[AsyncSession, Depends(get_db_session)]
):
    return PreciosPasesResponse(**await CajaService.precios_pases(session, current_staff.gimnasio_id))


@router.post(
    "/ventas",
    response_model=VentaResponseDto,
    status_code=status.HTTP_201_CREATED,
    summary="Registrar venta POS multi-ítem con bloqueo pesimista e idempotencia (RF-11)"
)
async def registrar_venta(
    data: RegistrarVentaRequest,
    x_idempotency_key: Annotated[
        str,
        Header(
            alias="X-Idempotency-Key",
            description="UUID o string único por operación para prevenir cobros duplicados",
            min_length=8,
            max_length=128
        )
    ],
    current_staff: Annotated[AuthenticatedStaff, Depends(require_permission("caja", "crear"))],
    session: Annotated[AsyncSession, Depends(get_db_session)]
):
    """
    Registra una venta POS atómica:
    - Exige turno de caja abierto para el cajero.
    - Bloqueo pesimista ordenado de productos (`FOR UPDATE`) para prevenir deadlocks.
    - Toma el precio autoritativo directo de `platform.productos.precio` (ignora el precio unitario del request).
    - Descuenta stock inmediatamente y registra movimiento en `stock_movimientos`.
    - Idempotencia segura con savepoint (`session.begin_nested()`) para evitar errores 500 ante colisiones simultáneas.
    """
    return await CajaService.registrar_venta(
        session=session,
        gym_id=current_staff.gimnasio_id,
        staff_id=current_staff.id,
        staff_rol=current_staff.rol,
        staff_nombre=current_staff.nombre,
        idempotency_key=x_idempotency_key,
        data=data
    )


@router.post(
    "/ventas/{venta_id}/anular",
    response_model=Dict[str, Optional[str]],
    summary="Anular venta, reingresar stock y registrar egreso en turno actual (RF-12)"
)
async def anular_venta(
    venta_id: Annotated[UUID, Path(description="UUID de la venta a anular")],
    data: AnularVentaRequest,
    x_idempotency_key: ClaveIdempotencia = None,
    *,
    current_staff: Annotated[AuthenticatedStaff, Depends(require_permission("caja", "eliminar"))],
    session: Annotated[AsyncSession, Depends(get_db_session)]
):
    """
    Anula una venta previa:
    - Exige turno de caja abierto del recepcionista (el dinero de la devolución sale del turno actual).
    - Reingresa stock al inventario y genera movimiento en kardex SOLO para ítems tipo 'producto'.
    - Registra el movimiento contable en `platform.devoluciones`.
    - Genera registro inmutable en auditoría con hash-chain.
    """
    await FacturacionService.exigir_anulacion_permitida(
        session, current_staff.gimnasio_id, current_staff.rol, venta_id=venta_id
    )
    await CajaService.anular_venta(
        session=session,
        gym_id=current_staff.gimnasio_id,
        venta_id=venta_id,
        staff_id=current_staff.id,
        staff_nombre=current_staff.nombre,
        data=data,
        idempotency_key=x_idempotency_key,
    )
    nota_id = await FacturacionService.al_anular_cobro(
        session, current_staff.gimnasio_id, venta_id=venta_id, motivo=data.motivo,
        staff_id=current_staff.id, staff_nombre=current_staff.nombre,
    )
    return {
        "mensaje": "Venta anulada y devolución registrada exitosamente",
        "venta_id": str(venta_id),
        "nota_credito_id": str(nota_id) if nota_id else None,
    }


# =============================================================================
# 3. PAGOS Y RENOVACIÓN DE MEMBRESÍA EN CAJA (RF-15, RF-16, RF-25)
# =============================================================================

@router.post(
    "/pagos-membresia",
    response_model=PagoMembresiaResponseDto,
    status_code=status.HTTP_201_CREATED,
    summary="Registrar pago y renovación de membresía ligado al turno (RF-15, RF-25)"
)
async def registrar_pago_membresia(
    data: RegistrarPagoMembresiaRequest,
    x_idempotency_key: Annotated[
        str,
        Header(
            alias="X-Idempotency-Key",
            description="UUID o string único por operación para prevenir cobros duplicados",
            min_length=8,
            max_length=128
        )
    ],
    current_staff: Annotated[AuthenticatedStaff, Depends(require_permission("caja", "crear"))],
    session: Annotated[AsyncSession, Depends(get_db_session)]
):
    """
    Registra el cobro de una membresía:
    - Liga el ingreso financiero al turno de caja abierto.
    - Extiende la fecha de vencimiento sumando los días adquiridos sin perder días restantes si no ha vencido.
    - Soporta idempotencia transaccional con manejo de condiciones de carrera.
    """
    return await CajaService.registrar_pago_membresia(
        session=session,
        gym_id=current_staff.gimnasio_id,
        staff_id=current_staff.id,
        staff_rol=current_staff.rol,
        staff_nombre=current_staff.nombre,
        idempotency_key=x_idempotency_key,
        data=data
    )


@router.post(
    "/pagos-membresia/{pago_id}/anular",
    response_model=Dict[str, Optional[str]],
    summary="Anular pago de membresía y revertir vigencia sin alterar accesos históricos (RF-16)"
)
async def anular_pago_membresia(
    pago_id: Annotated[UUID, Path(description="UUID del pago a anular")],
    data: AnularPagoMembresiaRequest,
    x_idempotency_key: ClaveIdempotencia = None,
    *,
    current_staff: Annotated[AuthenticatedStaff, Depends(require_permission("caja", "eliminar"))],
    session: Annotated[AsyncSession, Depends(get_db_session)]
):
    """
    Anula un pago de membresía:
    - Resta los días previamente agregados a la membresía.
    - Mantiene inalterados e inmutables los registros históricos de check-ins previos.
    - Marca el pago como anulado con justificación obligatoria y auditoría.
    """
    await FacturacionService.exigir_anulacion_permitida(
        session, current_staff.gimnasio_id, current_staff.rol, pago_membresia_id=pago_id
    )
    await CajaService.anular_pago_membresia(
        session=session,
        gym_id=current_staff.gimnasio_id,
        pago_id=pago_id,
        staff_id=current_staff.id,
        staff_nombre=current_staff.nombre,
        data=data,
        idempotency_key=x_idempotency_key,
    )
    nota_id = await FacturacionService.al_anular_cobro(
        session, current_staff.gimnasio_id, pago_membresia_id=pago_id, motivo=data.motivo,
        staff_id=current_staff.id, staff_nombre=current_staff.nombre,
    )
    return {
        "mensaje": "Pago de membresía anulado y vigencia revertida",
        "pago_id": str(pago_id),
        "nota_credito_id": str(nota_id) if nota_id else None,
    }


# =============================================================================
# 4. EGRESOS Y VALES DE CAJA (RF-14)
# =============================================================================

@router.post(
    "/egresos",
    response_model=EgresoResponseDto,
    status_code=status.HTTP_201_CREATED,
    summary="Registrar egreso o vale de caja menor (RF-14)"
)
async def registrar_egreso(
    data: RegistrarEgresoRequest,
    x_idempotency_key: ClaveIdempotencia = None,
    *,
    current_staff: Annotated[AuthenticatedStaff, Depends(require_permission("caja", "crear"))],
    session: Annotated[AsyncSession, Depends(get_db_session)]
):
    """
    Registra un retiro de efectivo de la caja menor (compra de insumos, vale, etc.):
    - Vinculado al turno de caja abierto.
    - Exige justificación/motivo obligatorio.
    - Puede dejar el balance de caja en saldo negativo sin bloquear la operación (RF-14).
    """
    return await CajaService.registrar_egreso(
        session=session,
        gym_id=current_staff.gimnasio_id,
        staff_id=current_staff.id,
        staff_nombre=current_staff.nombre,
        data=data,
        idempotency_key=x_idempotency_key,
    )
