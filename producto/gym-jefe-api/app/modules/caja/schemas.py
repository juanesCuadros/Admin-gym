from datetime import date, datetime
from decimal import Decimal
from typing import List, Literal, Optional
from uuid import UUID
from pydantic import BaseModel, Field, model_validator

from app.modules.facturacion.schemas import FacturaResumenDto, SolicitudFacturaDto


# --- Turnos de Caja ---
class AbrirTurnoRequest(BaseModel):
    base_inicial: Decimal = Field(Decimal("0.0"), ge=0, description="Base en efectivo con la que inicia el turno")


class CerrarTurnoRequest(BaseModel):
    efectivo_contado: Decimal = Field(..., ge=0, description="Efectivo físico real contado en caja al cerrar")


class CierreForzadoRequest(BaseModel):
    motivo: str = Field(..., min_length=4, max_length=255, description="Motivo obligatorio del cierre forzado por parte del Jefe")
    efectivo_contado: Optional[Decimal] = Field(None, ge=0, description="Efectivo contado si se realizó arqueo físico")


class CerrarTurnoAjenoRequest(BaseModel):
    conteo_efectivo: Decimal = Field(..., ge=0, description="Efectivo físico real contado en caja al cerrar turno ajeno")
    nota: Optional[str] = Field(None, max_length=500, description="Nota explicativa del cierre de turno ajeno")


class TurnoResumenDto(BaseModel):
    id: UUID
    gimnasio_id: UUID
    staff_id: UUID
    staff_nombre: Optional[str] = None
    base_inicial: Decimal
    abierto_en: datetime
    cerrado_en: Optional[datetime] = None
    estado: str  # 'abierto' | 'cerrado'
    ventas_efectivo: Decimal = Decimal("0.0")
    ventas_otro: Decimal = Decimal("0.0")
    pagos_membresia_efectivo: Decimal = Decimal("0.0")
    pagos_membresia_otro: Decimal = Decimal("0.0")
    egresos_efectivo: Decimal = Decimal("0.0")
    devoluciones_efectivo: Decimal = Decimal("0.0")
    # Efectivo que volvió a la caja al anular un gasto pagado en efectivo (B1).
    reintegros_efectivo: Decimal = Decimal("0.0")
    total_esperado_efectivo: Decimal = Decimal("0.0")
    efectivo_contado: Optional[Decimal] = None
    diferencia: Optional[Decimal] = None
    cierre_forzado: bool = False
    revisado_en: Optional[datetime] = None
    es_propio: bool = True
    abierto_por_nombre: Optional[str] = None
    cerrado_por_nombre: Optional[str] = None
    descuadre_atribuido_a_nombre: Optional[str] = None
    # GymDesk Escritorio: el turno es de una estación (A1). La web no cobra ni anula contra él.
    estacion_id: Optional[UUID] = None
    estacion_nombre: Optional[str] = None


# --- Punto de Venta (Ventas Multi-Ítem) ---
class TurnoHistorialDto(TurnoResumenDto):
    estado_revision: Optional[str] = None
    revisado_por_nombre: Optional[str] = None
    nota_revision: Optional[str] = None


class RevisarTurnoRequest(BaseModel):
    nota: str = Field(..., min_length=4, max_length=500, description="Qué encontró el Jefe al revisar el descuadre")


class ListadoTurnosResponse(BaseModel):
    items: List[TurnoHistorialDto]
    total: int
    pagina: int
    limite: int
    total_paginas: int


class VentaItemRequest(BaseModel):
    tipo: Literal["producto", "pase_dia", "pase_clase"] = Field(
        ...,
        description="Tipo de ítem comercial. Toda renovación de membresía debe pasar por /caja/pagos-membresia."
    )
    producto_id: Optional[UUID] = Field(None, description="UUID del producto (obligatorio si tipo == 'producto')")
    descripcion: str = Field(..., min_length=2, max_length=200, description="Descripción del ítem")
    cantidad: int = Field(..., gt=0, description="Cantidad a cobrar")
    precio_unitario: Optional[Decimal] = Field(
        None,
        ge=0,
        description="Precio del pase cuando el gimnasio no tiene uno configurado. Para productos y pases con precio configurado se ignora."
    )
    precio_cobrado: Optional[Decimal] = Field(None, ge=0, description="Precio unitario cobrado si tiene descuento")
    motivo_descuento: Optional[str] = Field(None, max_length=255, description="Motivo obligatorio si precio_cobrado < precio_lista")


class PreciosPasesResponse(BaseModel):
    """Precio del pase en COP. null = el gimnasio no lo configuró y quien cobra lo escribe."""
    pase_dia: Optional[int] = None
    pase_clase: Optional[int] = None


def validar_metodo_coherente(metodo: str, tipo_medio: str) -> None:
    """El método dice lo mismo que el tipo de medio: solo "efectivo" es efectivo y solo el efectivo entra al arqueo."""
    if tipo_medio == "mixto":
        return
    es_efectivo = metodo.strip().lower() == "efectivo"
    if es_efectivo and tipo_medio != "efectivo":
        raise ValueError("El método es efectivo, pero el tipo de medio es 'otro'. Escribe el medio con el que pagaron (nequi, tarjeta…).")
    if not es_efectivo and tipo_medio == "efectivo":
        raise ValueError(f"El método '{metodo.strip()}' no es efectivo, pero el tipo de medio es 'efectivo': no puede entrar al arqueo.")


class MedioPagoDto(BaseModel):
    """Una parte de un pago mixto."""
    metodo: str = Field(..., min_length=2, max_length=50, description="Método (efectivo, nequi, datáfono...)")
    tipo_medio: Literal["efectivo", "otro"] = Field(..., description="Solo la parte en efectivo entra al arqueo")
    monto: Decimal = Field(..., gt=0, description="Valor pagado con este medio")

    @model_validator(mode="after")
    def _metodo_coherente(self):
        validar_metodo_coherente(self.metodo, self.tipo_medio)
        return self


def validar_pago_mixto(tipo_medio: str, pagos: Optional[List[MedioPagoDto]], metodo: Optional[str] = None) -> None:
    if metodo is not None:
        validar_metodo_coherente(metodo, tipo_medio)
    if tipo_medio == "mixto" and (not pagos or len(pagos) < 2):
        raise ValueError("Un pago mixto necesita al menos dos medios de pago.")
    if tipo_medio != "mixto" and pagos:
        raise ValueError("El reparto entre medios solo aplica a un pago mixto.")


class RegistrarVentaRequest(BaseModel):
    deportista_id: Optional[UUID] = Field(None, description="UUID del deportista registrado (NULL si es cliente walk-in/anónimo)")
    metodo: str = Field(..., min_length=2, max_length=50, description="Método en texto libre (efectivo, nequi, daviplata, datáfono)")
    tipo_medio: Literal["efectivo", "otro", "mixto"] = Field(..., description="Categoría base del medio de pago")
    pagos: Optional[List[MedioPagoDto]] = Field(None, description="Reparto entre medios; obligatorio si tipo_medio es mixto")
    valor_recibido: Optional[Decimal] = Field(None, ge=0, description="Valor entregado por el cliente en pagos en efectivo")
    items: List[VentaItemRequest] = Field(..., min_length=1, description="Lista de ítems cobrados")
    factura: Optional[SolicitudFacturaDto] = Field(None, description="Solo si el cliente pide factura electrónica")

    @model_validator(mode="after")
    def _validar_medios(self):
        validar_pago_mixto(self.tipo_medio, self.pagos, self.metodo)
        return self


class VentaItemResponseDto(BaseModel):
    id: UUID
    tipo: str
    producto_id: Optional[UUID] = None
    descripcion: str
    cantidad: int
    precio_unitario: Decimal
    subtotal: Decimal
    precio_lista: Optional[Decimal] = None
    precio_cobrado: Optional[Decimal] = None
    descuento_pct: Optional[Decimal] = None
    motivo_descuento: Optional[str] = None


class VentaResponseDto(BaseModel):
    id: UUID
    turno_id: UUID
    deportista_id: Optional[UUID] = None
    total: Decimal
    metodo: str
    tipo_medio: str
    valor_recibido: Optional[Decimal] = None
    cambio_devuelto: Optional[Decimal] = None
    anulada: bool
    motivo_anulacion: Optional[str] = None
    idempotency_key: str
    items: List[VentaItemResponseDto]
    created_at: datetime
    medios: Optional[List[MedioPagoDto]] = None
    idempotente_reintento: bool = False
    factura: Optional[FacturaResumenDto] = None


class AnularVentaRequest(BaseModel):
    motivo: str = Field(..., min_length=4, max_length=255, description="Motivo obligatorio de la anulación")
    tipo_medio_reembolso: Literal["efectivo", "otro"] = Field(
        ...,
        description="Medio por el cual se devuelve el dinero (efectivo u otro). Puede ser distinto al medio original."
    )


# --- Pagos de Membresía ligados al turno ---
class RegistrarPagoMembresiaRequest(BaseModel):
    membresia_id: Optional[UUID] = Field(None, description="UUID de la membresía a renovar o cobrar")
    paquete_id: Optional[UUID] = Field(None, description="UUID del paquete a cobrar (un solo pago cubre N membresías)")
    monto: Decimal = Field(..., gt=0, description="Valor pagado")
    metodo: str = Field(..., min_length=2, max_length=50, description="Texto libre (efectivo, nequi, tarjeta)")
    tipo_medio: Literal["efectivo", "otro", "mixto"] = Field(..., description="Categoría de medio de pago")
    pagos: Optional[List[MedioPagoDto]] = Field(None, description="Reparto entre medios; obligatorio si tipo_medio es mixto")
    dias_agregados: int = Field(0, ge=0, description="Días de vigencia a sumar a la membresía")
    valor_recibido: Optional[Decimal] = Field(None, ge=0, description="Valor recibido si paga en efectivo para cálculo de cambio")
    precio_cobrado: Optional[Decimal] = Field(None, ge=0, description="Precio cobrado si tiene descuento")
    motivo_descuento: Optional[str] = Field(None, max_length=255, description="Motivo obligatorio si precio_cobrado < precio_lista")
    factura: Optional[SolicitudFacturaDto] = Field(None, description="Solo si el cliente pide factura electrónica")

    @model_validator(mode="after")
    def _validar_medios(self):
        validar_pago_mixto(self.tipo_medio, self.pagos, self.metodo)
        return self


class PagoMembresiaResponseDto(BaseModel):
    id: UUID
    turno_id: UUID
    membresia_id: Optional[UUID] = None
    paquete_id: Optional[UUID] = None
    monto: Decimal
    metodo: str
    tipo_medio: str
    dias_agregados: int
    nueva_fecha_vencimiento: Optional[date] = None
    precio_lista: Optional[Decimal] = None
    precio_cobrado: Optional[Decimal] = None
    descuento_pct: Optional[Decimal] = None
    motivo_descuento: Optional[str] = None
    valor_recibido: Optional[Decimal] = None
    cambio_devuelto: Optional[Decimal] = None
    anulado: bool
    motivo_anulacion: Optional[str] = None
    idempotency_key: str
    created_at: datetime
    idempotente_reintento: bool = False
    factura: Optional[FacturaResumenDto] = None


class AnularPagoMembresiaRequest(BaseModel):
    motivo: str = Field(..., min_length=4, max_length=255, description="Motivo obligatorio de anulación del pago")


# --- Egresos y Vales de Caja ---
class RegistrarEgresoRequest(BaseModel):
    monto: Decimal = Field(..., gt=0, description="Monto en efectivo a retirar de la caja")
    motivo: str = Field(..., min_length=4, max_length=255, description="Justificación del gasto o vale")


class EgresoResponseDto(BaseModel):
    id: UUID
    turno_id: UUID
    monto: Decimal
    motivo: str
    registrado_por_nombre: Optional[str] = None
    created_at: datetime


# --- Movimientos Consolidados del Turno ---
class MovimientoCajaItemDto(BaseModel):
    id: str
    tipo_movimiento: str  # 'venta' | 'pago_membresia' | 'egreso' | 'devolucion' | 'reintegro'
    monto: Decimal
    metodo: Optional[str] = None
    tipo_medio: Optional[str] = None
    concepto: str
    anulado: bool = False
    ts: datetime


class HistorialMovimientosTurnoResponse(BaseModel):
    turno_id: UUID
    total_movimientos: int
    items: List[MovimientoCajaItemDto]
