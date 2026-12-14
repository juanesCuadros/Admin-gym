from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_session
from app.core.dependencies import AuthenticatedDeportista, get_current_deportista
from app.modules.portal_deportista.schemas import (
    ActualizarPerfilDeportistaRequest,
    AsistenciasPortalResponse,
    CredencialPortalResponse,
    EstablecerPasswordDeportistaRequest,
    FinanzasDeportistaResponse,
    FotoPerfilResponse,
    IniciarAccesoDeportistaRequest,
    IniciarAccesoDeportistaResponse,
    LoginDeportistaResponse,
    LoginPasswordDeportistaRequest,
    MedicionesPortalResponse,
    MedicionPortalItem,
    PerfilDeportistaResponse,
    RefreshPortalRequest,
    RefreshPortalResponse,
    RegistrarMedicionPortalRequest,
    SubirFotoPerfilRequest,
    TemaPortalResponse,
    ValidarPinDeportistaRequest,
    ValidarPinDeportistaResponse,
)
from app.modules.credenciales.service import CredencialService, svg_del_qr
from app.modules.portal_deportista import alertas as alertas_portal
from app.modules.portal_deportista import rutina as rutina_portal
from app.modules.portal_deportista.service import PortalDeportistaService
from app.core.credencial_qr import DatosCredencial, firmar, llave_configurada

router = APIRouter(prefix="/portal", tags=["12. Portal del Deportista"])


# =====================================================================
# 1. RUTAS PÚBLICAS DE AUTENTICACIÓN Y ACTIVACIÓN CON PIN
# =====================================================================

@router.post(
    "/auth/iniciar",
    response_model=IniciarAccesoDeportistaResponse,
    summary="Paso 1: Ingresar correo (envía PIN por correo si es 1ra vez o recuperación, con protección anti-enumeración)",
)
async def iniciar_acceso_portal(
    data: IniciarAccesoDeportistaRequest,
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.iniciar_acceso(session, data)


@router.post(
    "/auth/validar-pin",
    response_model=ValidarPinDeportistaResponse,
    summary="Paso 2: Validar código PIN de 6 dígitos y emitir ticket temporal para crear contraseña",
)
async def validar_pin_portal(
    data: ValidarPinDeportistaRequest,
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.validar_pin(session, data)


@router.post(
    "/auth/establecer-password",
    response_model=LoginDeportistaResponse,
    summary="Paso 3: Establecer y confirmar contraseña segura e iniciar sesión automáticamente",
)
async def establecer_password_portal(
    data: EstablecerPasswordDeportistaRequest,
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.establecer_password(session, data)


@router.post(
    "/auth/login",
    response_model=LoginDeportistaResponse,
    summary="Iniciar sesión con correo y contraseña (deportistas ya activados)",
)
async def login_portal(
    data: LoginPasswordDeportistaRequest,
    request: Request,
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    client_ip = request.client.host if request.client else None
    return await PortalDeportistaService.login_password(session, data, client_ip)


# =====================================================================
# 2. RUTAS PROTEGIDAS DEL DEPORTISTA (CERO IDOR)
# =====================================================================

@router.post(
    "/auth/refresh",
    response_model=RefreshPortalResponse,
    summary="Renovar la sesión de la app con el refresh (rota; reusar uno viejo revoca la sesión)",
)
async def refresh_portal(
    data: RefreshPortalRequest,
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.renovar_sesion(session, data.refresh_token)


@router.post(
    "/auth/logout",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Cerrar la sesión de este celular (revoca su refresh)",
)
async def logout_portal(
    data: RefreshPortalRequest,
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    await PortalDeportistaService.cerrar_sesion(session, data.refresh_token)


@router.get(
    "/rutina",
    response_model=rutina_portal.RutinasPortalResponse,
    summary="Rutinas activas asignadas al deportista (solo lectura)",
)
async def get_rutina_portal(
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await rutina_portal.obtener(session, current_dep)


@router.get(
    "/alertas",
    response_model=alertas_portal.AlertasSocioResponse,
    summary="Alertas del socio (plan por vencer, en gracia, vencido, congelado, sin plan), calculadas al pedirlas",
)
async def get_alertas_portal(
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    perfil = await PortalDeportistaService.obtener_perfil(session, current_dep)
    return await alertas_portal.calcular(session, current_dep, perfil)


@router.get(
    "/tema",
    response_model=TemaPortalResponse,
    summary="Colores y logo del gimnasio del deportista autenticado (la app los pide después de entrar)",
)
async def get_tema_portal(
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.obtener_tema(session, current_dep)


@router.get(
    "/perfil",
    response_model=PerfilDeportistaResponse,
    summary="Obtener perfil, estado de membresía y resumen del deportista autenticado",
)
async def get_perfil_portal(
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.obtener_perfil(session, current_dep)


@router.get(
    "/credencial",
    response_model=CredencialPortalResponse,
    summary="QR firmado de entrada del deportista autenticado (E-44)",
)
async def get_credencial_portal(
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    """
    Devuelve el QR vigente. Si el vencimiento cambió sin pasar por un cobro (carga inicial, congelamiento),
    aquí se emite el nuevo. El id del socio sale del token: nadie puede pedir el QR de otro.
    """
    llave = llave_configurada()
    if llave is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"codigo": "QR_NO_CONFIGURADO", "mensaje": "El QR de entrada todavía no está disponible. Pregunta en recepción."},
        )
    vigente = await CredencialService.actualizar(session, current_dep.gimnasio_id, current_dep.deportista_id)
    if vigente is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"codigo": "SIN_MEMBRESIA", "mensaje": "Aún no tienes una membresía. Tu QR aparece cuando pagues una."},
        )
    kid, privada = llave
    codigo = firmar(
        DatosCredencial(kid=kid, gimnasio_id=current_dep.gimnasio_id, deportista_id=current_dep.deportista_id,
                        serie=vigente.serie, vence=vigente.vence),
        privada,
    )
    return CredencialPortalResponse(codigo=codigo, svg=svg_del_qr(codigo), serie=vigente.serie, vence=vigente.vence)


@router.patch(
    "/perfil",
    response_model=PerfilDeportistaResponse,
    summary="Actualizar nombre y datos personales autorizados del deportista",
)
async def patch_perfil_portal(
    req: ActualizarPerfilDeportistaRequest,
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.actualizar_perfil(session, current_dep, req)


@router.get(
    "/perfil/foto",
    response_model=FotoPerfilResponse,
    summary="Obtener foto de perfil optimizada del deportista autenticado",
)
async def get_foto_perfil_portal(
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.obtener_foto_perfil(session, current_dep)


@router.put(
    "/perfil/foto",
    response_model=FotoPerfilResponse,
    summary="Subir o reemplazar foto de perfil (auto-comprimida a WebP <= 64 KB)",
)
async def put_foto_perfil_portal(
    req: SubirFotoPerfilRequest,
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.subir_foto_perfil(session, current_dep, req)


@router.delete(
    "/perfil/foto",
    response_model=FotoPerfilResponse,
    summary="Eliminar foto de perfil del deportista",
)
async def delete_foto_perfil_portal(
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.eliminar_foto_perfil(session, current_dep)


@router.get(
    "/finanzas",
    response_model=FinanzasDeportistaResponse,
    summary="Consultar historial de pagos de membresías y compras en tienda del deportista",
)
async def get_finanzas_portal(
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.obtener_finanzas(session, current_dep)


@router.get(
    "/mediciones",
    response_model=MedicionesPortalResponse,
    summary="Obtener historial de medidas corporales y resumen de progreso",
)
async def get_mediciones_portal(
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.obtener_mediciones(session, current_dep)


@router.post(
    "/mediciones",
    response_model=MedicionPortalItem,
    status_code=status.HTTP_201_CREATED,
    summary="Registrar nueva medición corporal desde el portal con cálculo automático de progreso",
)
async def post_medicion_portal(
    req: RegistrarMedicionPortalRequest,
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.registrar_medicion(session, current_dep, req)


@router.get(
    "/asistencias",
    response_model=AsistenciasPortalResponse,
    summary="Consultar resumen, calendario mensual e historial de asistencias al gimnasio",
)
async def get_asistencias_portal(
    current_dep: Annotated[AuthenticatedDeportista, Depends(get_current_deportista)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await PortalDeportistaService.obtener_asistencias(session, current_dep)

