"""
Schemas Pydantic para el Módulo 5: Membresías y Planes (RF-24 a RF-27, RF-42).
Incluye DTOs para catálogo de planes con versionado optimista, ciclo de vida de membresías,
cambio de plan sin prorrateo y congelamiento/descongelamiento con tope de días.
"""
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID
from pydantic import BaseModel, Field, field_validator, model_validator

from app.modules.caja.schemas import MedioPagoDto, validar_metodo_coherente
from app.modules.facturacion.schemas import SolicitudFacturaDto

from app.modules.caja.schemas import PagoMembresiaResponseDto


# =============================================================================
# 1. CATÁLOGO DE PLANES (RF-24)
# =============================================================================

class CrearPlanRequest(BaseModel):
    nombre: str = Field(..., min_length=2, max_length=100, description="Nombre del plan (único por gimnasio)")
    precio: Decimal = Field(..., ge=0, description="Precio en moneda local")
    duracion_dias: int = Field(..., gt=0, description="Duración en días del plan")
    tipo: Literal["individual", "pareja", "familiar"] = Field(
        ..., description="Modalidad del plan: individual, pareja o familiar"
    )
    cupo_personas: int = Field(1, ge=1, description="Cantidad máxima de beneficiarios")

    @field_validator("nombre")
    @classmethod
    def validar_nombre(cls, v: str) -> str:
        s = v.strip()
        if not s:
            raise ValueError("El nombre del plan no puede estar vacío.")
        return s


class EditarPlanRequest(BaseModel):
    nombre: Optional[str] = Field(None, min_length=2, max_length=100)
    precio: Optional[Decimal] = Field(None, ge=0)
    duracion_dias: Optional[int] = Field(None, gt=0)
    tipo: Optional[Literal["individual", "pareja", "familiar"]] = None
    cupo_personas: Optional[int] = Field(None, ge=1)
    version: int = Field(..., description="Versión esperada para control de concurrencia optimista")


class CambiarEstadoPlanRequest(BaseModel):
    activo: bool = Field(..., description="Nuevo estado del plan (true=activo, false=inactivo)")


class PlanResponse(BaseModel):
    id: UUID
    gimnasio_id: UUID
    nombre: str
    precio: Decimal
    duracion_dias: int
    tipo: str
    cupo_personas: int
    activo: bool
    version: int
    created_at: datetime
    updated_at: datetime


class PlanesListResponse(BaseModel):
    items: List[PlanResponse]
    total: int


# =============================================================================
# 2. GESTIÓN DE MEMBRESÍAS Y CICLO DE VIDA (RF-25, RF-27, RF-42)
# =============================================================================

class PagoVentaDto(BaseModel):
    """
    Cobro que acompaña la venta de un plan (asignar, plan grupal o cambio de plan). Se registra en el turno
    de caja propio, en la misma transacción que la membresía, y no suma días: la vigencia la da el plan.
    Mismas reglas de descuento que `POST /caja/pagos-membresia`.
    """
    monto: Decimal = Field(..., gt=0, description="Valor cobrado")
    metodo: str = Field(..., min_length=2, max_length=50, description="Texto libre (efectivo, nequi, tarjeta)")
    tipo_medio: Literal["efectivo", "otro", "mixto"] = Field(..., description="Categoría de medio de pago")
    pagos: Optional[List[MedioPagoDto]] = Field(None, description="Reparto entre medios si el pago es mixto")
    precio_cobrado: Optional[Decimal] = Field(None, ge=0, description="Precio cobrado si tiene descuento")
    motivo_descuento: Optional[str] = Field(None, max_length=255, description="Obligatorio si hay descuento")
    valor_recibido: Optional[Decimal] = Field(None, ge=0, description="Valor recibido en efectivo, para el cambio")
    factura: Optional[SolicitudFacturaDto] = Field(None, description="Solo si el cliente pide factura electrónica")

    @model_validator(mode="after")
    def _metodo_coherente(self):
        validar_metodo_coherente(self.metodo, self.tipo_medio)
        return self


class AsignarMembresiaRequest(BaseModel):
    deportista_id: UUID = Field(..., description="UUID del deportista que recibe la membresía")
    plan_id: UUID = Field(..., description="UUID del plan tarifario a asignar")
    fecha_inicio: Optional[date] = Field(None, description="Fecha de inicio (default hoy local)")
    pago: PagoVentaDto = Field(..., description="Cobro de la venta, en el mismo paso")


class CambiarPlanRequest(BaseModel):
    nuevo_plan_id: UUID = Field(..., description="UUID del nuevo plan a contratar")
    motivo: Optional[str] = Field(None, max_length=255, description="Motivo opcional del cambio de plan")
    pago: PagoVentaDto = Field(..., description="Cobro del plan nuevo, en el mismo paso")


class CancelarMembresiaRequest(BaseModel):
    motivo: str = Field(..., min_length=4, max_length=255, description="Motivo obligatorio de la cancelación")


class CongelarMembresiaRequest(BaseModel):
    motivo: Optional[str] = Field(None, max_length=255, description="Motivo opcional del congelamiento")
    dias: Optional[int] = Field(None, ge=1, description="Días programados de congelamiento")
    fecha_fin: Optional[date] = Field(None, description="Fecha programada de fin del congelamiento")


class MembresiaResponse(BaseModel):
    id: UUID
    gimnasio_id: UUID
    deportista_id: UUID
    plan_id: UUID
    plan_nombre: str
    fecha_inicio: date
    fecha_vencimiento: date
    cancelada: bool
    estado_calculado: str
    dias_restantes_o_vencido: int
    congelamiento_activo: bool
    congelamiento_id: Optional[UUID] = None
    plan_precio_vendido: Optional[Decimal] = None
    plan_duracion_dias_vendida: Optional[int] = None
    created_at: datetime
    updated_at: datetime
    # Pago de la venta (asignar y cambio de plan). Ausente en las consultas.
    pago: Optional[PagoMembresiaResponseDto] = None


class MembresiaListItemResponse(BaseModel):
    id: UUID
    deportista_id: UUID
    deportista_nombre: str
    deportista_documento: str
    deportista_correo: Optional[str] = None
    deportista_telefono: Optional[str] = None
    deportista_activo: Optional[bool] = True
    plan_id: UUID
    plan_nombre: str
    fecha_inicio: date
    fecha_vencimiento: date
    cancelada: bool
    estado_calculado: str
    dias_restantes_o_vencido: int
    congelamiento_activo: bool
    congelamiento_id: Optional[UUID] = None
    plan_precio_vendido: Optional[Decimal] = None
    plan_duracion_dias_vendida: Optional[int] = None
    created_at: Optional[datetime] = None


class AvisoVencimientoItem(BaseModel):
    membresia_id: UUID
    deportista_id: UUID
    deportista_nombre: str
    deportista_documento: str
    deportista_telefono: Optional[str] = None
    plan_nombre: str
    fecha_vencimiento: date
    dias: int
    situacion: Literal["por_vencer", "en_gracia"]
    ultimo_aviso_en: Optional[datetime] = None
    ultimo_aviso_por: Optional[str] = None


class AvisosVencimientoResponse(BaseModel):
    items: List[AvisoVencimientoItem]
    total: int


class MembresiasPaginadasResponse(BaseModel):
    items: List[MembresiaListItemResponse]
    total: int
    skip: int
    limit: int


class CongelamientoItemResponse(BaseModel):
    id: UUID
    fecha_inicio: date
    fecha_fin: Optional[date] = None
    dias: Optional[int] = None
    vigente: bool
    registrado_por_nombre: Optional[str] = None
    created_at: datetime


class FichaMembresiaResponse(BaseModel):
    membresia: MembresiaResponse
    congelamientos: List[CongelamientoItemResponse]
    pagos: List[Dict[str, Any]]


# =============================================================================
# 4. PLANES GRUPALES Y PAQUETES (GW-RF-52, Contrato 1.3)
# =============================================================================

class CrearPaqueteRequest(BaseModel):
    plan_id: UUID = Field(..., description="UUID del plan grupal/paquete a contratar")
    titular_id: UUID = Field(..., description="UUID del deportista titular (debe ser mayor de edad y beneficiario)")
    beneficiarios: List[UUID] = Field(..., min_length=1, description="Lista de UUIDs de todos los beneficiarios (incluyendo al titular)")
    fecha_inicio: Optional[date] = Field(None, description="Fecha de inicio general (default hoy local)")
    pago: PagoVentaDto = Field(..., description="Un solo cobro por todo el paquete, en el mismo paso")


class PaqueteMembresiaItemDto(BaseModel):
    id: UUID
    deportista_id: UUID
    deportista_nombre: str
    fecha_inicio: date
    fecha_vencimiento: date
    precio_asignado: Decimal


class CrearPaqueteResponse(BaseModel):
    paquete_id: UUID
    membresias: List[PaqueteMembresiaItemDto]
    pago: Optional[PagoMembresiaResponseDto] = None


class TitularResumenDto(BaseModel):
    id: UUID
    nombre: str
    telefono: Optional[str] = None


class DetallePaqueteResponse(BaseModel):
    id: UUID
    plan_nombre: str
    titular: TitularResumenDto
    membresias: List[PaqueteMembresiaItemDto]
